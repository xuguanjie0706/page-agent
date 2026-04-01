import { PageController } from '@page-agent/page-controller'

import { Strategy, StrategyExecutionResult, StrategyStep } from './types'

export class Executor {
	private controller: PageController

	constructor(controller: PageController) {
		this.controller = controller
	}

	/**
	 * Execute a sequence of strategy steps
	 */
	async execute(
		strategy: Strategy,
		context: { triggerIndex: number; expectedText?: string }
	): Promise<StrategyExecutionResult> {
		const result: StrategyExecutionResult = {
			success: true,
			trace: [],
		}

		// Clean stale popper markers before executing any strategy
		this.cleanStalePopperMarkers()

		for (const step of strategy.steps) {
			try {
				const res = await this.executeStep(step, context)
				result.trace.push({
					step,
					status: res.success ? 'success' : 'failure',
					message: res.message,
				})

				if (!res.success) {
					result.success = false
					break
				}
			} catch (e: any) {
				result.success = false
				result.trace.push({
					step,
					status: 'failure',
					message: String(e.message || e),
				})
				break
			}
		}

		return result
	}

	private async executeStep(
		step: StrategyStep,
		context: { triggerIndex: number; expectedText?: string }
	): Promise<{ success: boolean; message: string }> {
		const { action, target, text, timeout } = step
		const targetValue = this.resolveVariable(target.value, context)

		switch (action) {
			case 'click': {
				if (target.type === 'index') {
					// Prevent closing the dropdown if it's already open
					if (targetValue === String(context.triggerIndex)) {
						const activePopper = document.querySelector('[data-compat-active-popper="true"]')
						if (activePopper && this.isElementVisible(activePopper as HTMLElement)) {
							return { success: true, message: 'Skipped click: Dropdown already visible' }
						}
					}

					const res = await this.controller.clickElement(Number(targetValue))
					return { success: res.success, message: res.message }
				}
				const el = document.querySelector(targetValue)!
				if (!el) return { success: false, message: `Selector not found: ${targetValue}` }
				this.robustClick(el as HTMLElement)
				return { success: true, message: `Clicked selector ${targetValue}` }
			}

			case 'waitForVisible': {
				const visible = await this.waitForSelector(targetValue, timeout || 2000)
				return {
					success: visible,
					message: visible
						? `Selector ${targetValue} is visible`
						: `Timeout waiting for ${targetValue}`,
				}
			}

			case 'clickByText': {
				const searchText = this.resolveVariable(text || '', context).trim()
				// Wait a small bit for slow dropdown animations
				await new Promise((r) => setTimeout(r, 200))

				// 1. Search within the specified parent container
				const parent = document.querySelector(targetValue as string) || document.body
				let item = this.findVisibleElementByText(parent as HTMLElement, searchText)

				// 2. Fallback: search body-level poppers (LCAP teleports poppers to body)
				if (!item) {
					item = this.findInBodyLevelPoppers(searchText)
				}

				// 3. Last resort: search the entire document
				if (!item) {
					item = this.findVisibleElementByText(document.body, searchText)
				}

				if (!item)
					return {
						success: false,
						message: `Text "${searchText}" not found in ${targetValue} or body-level poppers`,
					}
				this.robustClick(item)
				return { success: true, message: `Clicked text "${searchText}"` }
			}

			case 'openDropdown': {
				// Composite action: click trigger + wait for dropdown to appear
				const maxRetries = 2
				for (let attempt = 0; attempt <= maxRetries; attempt++) {
					// Clean stale markers
					this.cleanStalePopperMarkers()

					// Click the trigger element
					if (target.type === 'index') {
						const res = await this.controller.clickElement(Number(targetValue))
						if (!res.success) {
							return { success: false, message: `Failed to click trigger: ${res.message!}` }
						}
					} else {
						const triggerEl = document.querySelector(targetValue)!
						if (!triggerEl) return { success: false, message: `Trigger not found: ${targetValue}` }
						this.robustClick(triggerEl as HTMLElement)
					}

					// Wait for a popper/dropdown to become visible
					await new Promise((r) => setTimeout(r, 300))
					const popper = await this.findActiveLCAPPopper(timeout || 1500)
					if (popper) {
						return { success: true, message: `Dropdown opened (attempt ${attempt + 1})` }
					}

					if (attempt < maxRetries) {
						await new Promise((r) => setTimeout(r, 200))
					}
				}
				return {
					success: false,
					message: `Dropdown did not appear after ${maxRetries + 1} attempts`,
				}
			}

			case 'verifyValue': {
				// Handle both input values and text content
				let verifyTarget: HTMLElement | null = null
				if (target.type === 'index') {
					const node = (this.controller as any).selectorMap.get(Number(targetValue))
					verifyTarget = node?.ref || null
				} else {
					verifyTarget = document.querySelector(targetValue) as HTMLElement | null
				}

				if (!verifyTarget) return { success: false, message: `Verify target not found` }
				const actual = this.normalizeText(
					(verifyTarget as HTMLInputElement).value ||
						verifyTarget.innerText ||
						verifyTarget.textContent ||
						''
				)
				const expected = this.normalizeText(this.resolveVariable(step.expected || '', context))
				const match = actual.includes(expected)
				return {
					success: match,
					message: match
						? `Verified "${expected}"`
						: `Value mismatch: expected ${expected}, got ${actual}`,
				}
			}

			case 'inputText': {
				if (target.type === 'index') {
					const res = await this.controller.inputText(
						Number(targetValue),
						this.resolveVariable(text || '', context)
					)
					return { success: res.success, message: res.message }
				}
				const inputEl = document.querySelector(targetValue)!
				if (!inputEl) return { success: false, message: `Input selector not found: ${targetValue}` }
				this.robustInput(inputEl as HTMLElement, this.resolveVariable(text || '', context))
				return { success: true, message: `Inputted text to ${targetValue}` }
			}

			default:
				return { success: false, message: `Unknown primitive: ${action}` }
		}
	}

	private robustInput(el: HTMLElement, text: string) {
		el.focus()
		if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
			el.value = text
			el.dispatchEvent(new Event('input', { bubbles: true }))
			el.dispatchEvent(new Event('change', { bubbles: true }))
		} else {
			// Replace deprecated execCommand('insertText') with Selection/Range manipulation
			const selection = window.getSelection()
			if (selection && selection.rangeCount > 0) {
				const range = selection.getRangeAt(0)
				range.deleteContents()
				const textNode = document.createTextNode(text)
				range.insertNode(textNode)
				selection.collapse(textNode, text.length)
			}
			el.dispatchEvent(new Event('input', { bubbles: true }))
		}
	}

	/**
	 * Dispatch click events in the correct order for Vue/LCAP frameworks.
	 * Matches the proven sequence from page-controller's clickElement.
	 */
	private robustClick(el: HTMLElement) {
		// Scroll into view if needed
		if (typeof (el as any).scrollIntoViewIfNeeded === 'function') {
			;(el as any).scrollIntoViewIfNeeded()
		} else {
			el.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' })
		}

		// Hover sequence (mouseenter → mouseover)
		el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }))
		el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }))

		// Pointer events for frameworks that listen on pointer events
		el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))

		// Click sequence: mousedown → focus → mouseup → click
		el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
		el.focus()
		el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
		el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

		// Pointer up
		el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
	}

	private resolveVariable(val: string | number, context: any): string {
		if (typeof val !== 'string') return String(val)
		let result = val
		if (val.includes('{{triggerIndex}}'))
			result = result.replace('{{triggerIndex}}', context.triggerIndex)
		if (val.includes('{{expectedText}}'))
			result = result.replace('{{expectedText}}', context.expectedText || '')
		return result
	}

	private async waitForSelector(selector: string, timeout: number): Promise<boolean> {
		return new Promise((resolve) => {
			const start = Date.now()
			const check = () => {
				const el = document.querySelector(selector)!
				if (el && this.isElementVisible(el as HTMLElement)) return resolve(true)
				if (Date.now() - start > timeout) return resolve(false)
				requestAnimationFrame(check)
			}
			check()
		})
	}

	/**
	 * Find active LCAP popper that just appeared.
	 * Searches for m-popper, u-select_popper, and generic floating layers.
	 */
	private async findActiveLCAPPopper(timeout: number): Promise<HTMLElement | null> {
		return new Promise((resolve) => {
			const start = Date.now()
			const check = () => {
				// LCAP-specific popper selectors
				const lcapSelectors = [
					'[class*="m-popper"]',
					'[class*="popper"]',
					'[class*="u-select_popper"]',
					'[class*="dropdown"]',
					'[class*="popup"]',
					'[class*="select_wrap"]',
				]

				for (const selector of lcapSelectors) {
					const candidates = document.querySelectorAll(selector)
					for (const el of Array.from(candidates)) {
						const element = el as HTMLElement
						const style = window.getComputedStyle(element)
						if (
							style.display !== 'none' &&
							style.visibility !== 'hidden' &&
							style.opacity !== '0' &&
							element.offsetHeight > 0 &&
							element.offsetWidth > 0
						) {
							element.setAttribute('data-compat-active-popper', 'true')
							return resolve(element)
						}
					}
				}

				if (Date.now() - start > timeout) return resolve(null)
				requestAnimationFrame(check)
			}
			check()
		})
	}

	/**
	 * Search body-level (teleported) poppers for text.
	 * LCAP's m-popper often appends dropdown menus to document.body.
	 */
	private findInBodyLevelPoppers(text: string): HTMLElement | null {
		const normalizedQuery = this.normalizeText(text)

		// Find all popper-like elements that are direct children of body or positioned absolutely
		const popperSelectors = [
			'body > [class*="popper"]',
			'body > [class*="popup"]',
			'body > [class*="dropdown"]',
			'body > [class*="select"]',
			'[class*="m-popper"]',
			'[class*="u-select_popper"]',
			'[data-compat-active-popper="true"]',
		]

		for (const selector of popperSelectors) {
			const poppers = document.querySelectorAll(selector)
			for (const popper of Array.from(poppers)) {
				const el = popper as HTMLElement
				if (!this.isElementVisible(el)) continue

				const match = this.findVisibleElementByText(el, text)
				if (match) return match
			}
		}

		return null
	}

	/**
	 * Remove stale data-compat-active-popper markers from the DOM
	 */
	private cleanStalePopperMarkers() {
		const staleMarkers = document.querySelectorAll('[data-compat-active-popper="true"]')
		for (const el of Array.from(staleMarkers)) {
			el.removeAttribute('data-compat-active-popper')
		}
	}

	private isElementVisible(el: HTMLElement): boolean {
		if (!el) return false
		const style = window.getComputedStyle(el)
		return (
			style.display !== 'none' &&
			style.visibility !== 'hidden' &&
			style.opacity !== '0' &&
			el.offsetHeight > 0
		)
	}

	private normalizeText(text: string): string {
		return text.replace(/\s+/g, '').toLowerCase()
	}

	private findVisibleElementByText(parent: HTMLElement, text: string): HTMLElement | null {
		const normalizedQuery = this.normalizeText(text)

		const walker = document.createTreeWalker(parent, NodeFilter.SHOW_ELEMENT, {
			acceptNode: (node) => {
				const el = node as HTMLElement
				const content = el.innerText || el.textContent || ''
				const normalizedContent = this.normalizeText(content)

				if (normalizedContent.includes(normalizedQuery) && this.isElementVisible(el)) {
					return NodeFilter.FILTER_ACCEPT
				}
				return NodeFilter.FILTER_SKIP
			},
		})

		let lastMatch = null
		let node: Node | null
		while ((node = walker.nextNode())) {
			lastMatch = node as HTMLElement
		}
		// Return the deepest match (likely the specific button/item)
		return lastMatch
	}
}

import { Fingerprint } from './types'

export class Detector {
	private sessionPrefixes = new Set<string>()

	constructor() {
		this.initializePrefixes()
	}

	/**
	 * Scans the viewport for high-frequency prefixes (e.g. "el-", "ant-", "u-")
	 */
	private initializePrefixes() {
		if (typeof window === 'undefined') return

		const prefixCounts: Record<string, number> = {}
		const blacklistedWords = ['is', 'has', 'not', 'no', 'js', 'on', 'data']

		const elements = document.querySelectorAll('*')
		elements.forEach((el) => {
			const classNames = Array.from(el.classList)
			classNames.forEach((name) => {
				const parts = name.split('-')
				if (parts.length > 1) {
					const prefix = parts[0]
					// Allow 1-letter prefixes (u-, i-, v-)
					if (prefix.length >= 1 && !blacklistedWords.includes(prefix)) {
						prefixCounts[prefix] = (prefixCounts[prefix] || 0) + 1
					}
				}
			})
		})

		// Low threshold (>=2) to capture specialized library prefixes
		Object.entries(prefixCounts).forEach(([prefix, count]) => {
			if (count >= 2) {
				this.sessionPrefixes.add(prefix)
			}
		})
	}

	/**
	 * Extracts semantic classes and hash fingerprint
	 */
	async calculateFingerprint(
		trigger: HTMLElement,
		dropdown: HTMLElement | null,
		failedAction: string
	): Promise<Fingerprint> {
		const triggerSemantics = this.processElement(trigger)
		const dropdownSemantics = this.processElement(dropdown!)

		const rawString = `${triggerSemantics.join(',')}|${dropdownSemantics.join(',')}|${failedAction}`
		const hashValue = await this.hashString(rawString)

		const detectedPrefix = Array.from(this.sessionPrefixes)[0] || 'unknown'

		return {
			fingerprint: `${this.getEnvIdentifier()}:${hashValue}`,
			confidence: this.sessionPrefixes.size > 0 ? 'high' : 'low',
			modifiers: [],
			meta: {
				triggerSemanticClasses: triggerSemantics,
				dropdownSemanticClasses: dropdownSemantics,
				failedAction,
				detectedPrefix,
			},
		}
	}

	/**
	 * Strip prefixes and filter state/noise classes
	 * Also strips hash suffixes typical in CSS Modules/LCAP
	 */
	processElement(el: HTMLElement): string[] {
		if (!el || el.nodeType !== 1 || !el.classList) return []
		const classNames = Array.from(el.classList as DOMTokenList)
		const semanticClasses: string[] = []

		classNames.forEach((name) => {
			let processed = name
			let foundPrefix = false

			for (const prefix of this.sessionPrefixes) {
				if (name.startsWith(`${prefix}-`)) {
					processed = name.substring(prefix.length + 1)
					foundPrefix = true
					break
				}
			}

			// Aggressive hash stripping:
			// 1. __hash (e.g. __62hpxsyX)
			// 2. --hash
			// 3. -vX (versioning)
			processed = processed.replace(/(__|--|-)[a-zA-Z0-9]{5,}$/, '')
			processed = processed.replace(/-v[0-9]+$/, '')

			// Filter out state classes (is-, has-, not-)
			if (
				!processed.startsWith('is-') &&
				!processed.startsWith('has-') &&
				!processed.startsWith('not-')
			) {
				// We consider it semantic if it had a prefix OR it's long enough to be an identifier
				if (foundPrefix || (processed.length > 4 && !processed.includes('-'))) {
					semanticClasses.push(processed)
				}
			}
		})

		return semanticClasses.sort()
	}

	private async hashString(input: string): Promise<string> {
		if (typeof window !== 'undefined' && window.crypto?.subtle) {
			const encoder = new TextEncoder()
			const data = encoder.encode(input)
			const hashBuffer = await crypto.subtle.digest('SHA-1', data)
			const hashArray = Array.from(new Uint8Array(hashBuffer))
			return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
		}
		let h = 0
		for (let i = 0; i < input.length; i++) h = (Math.imul(31, h) + input.charCodeAt(i)) | 0
		return Math.abs(h).toString(16)
	}

	private getEnvIdentifier(): string {
		if (typeof window === 'undefined') return 'unknown'
		if ((window as any).Vue) return 'vue'
		if ((window as any).React) return 'react'
		try {
			if (document.querySelector('[data-reactroot]')) return 'react'
			if (document.querySelector('[ng-version]')) return 'angular'
		} catch (e) {
			// Ignore errors in detection
		}
		return 'vanilla'
	}

	/**
	 * Heuristic to identify if an element is a custom select/dropdown trigger
	 */
	isSelectish(el: HTMLElement): boolean {
		if (!el || el.nodeType !== 1 || !el.classList) return false
		if (el.tagName?.toLowerCase() === 'select') return true

		const classNames = Array.from(el.classList as DOMTokenList)
			.join(' ')
			.toLowerCase()
		const semantics = ['select', 'dropdown', 'picker', 'combobox', 'popper']

		// Check for common class names or ARIA roles
		const hasSemanticClass = semantics.some((s) => classNames.includes(s))
		const hasAriaRole = ['combobox', 'listbox', 'button'].includes(el.getAttribute('role') || '')
		const hasAriaHasPopup =
			el.getAttribute('aria-haspopup') === 'true' || el.getAttribute('aria-haspopup') === 'listbox'

		// LCAP specific: u-select, m-popper
		const isLCAPSelect = classNames.includes('u-select') || classNames.includes('m-popper')

		return hasSemanticClass || hasAriaRole || hasAriaHasPopup || isLCAPSelect
	}

	/**
	 * Heuristic to identify if an element is a custom input field (div-based or contenteditable)
	 */
	isInputish(el: HTMLElement): boolean {
		if (!el || el.nodeType !== 1) return false
		const tag = el.tagName?.toLowerCase()
		if (['input', 'textarea'].includes(tag)) return true
		if (el.contentEditable === 'true') return true

		const classNames = Array.from(el.classList || [])
			.join(' ')
			.toLowerCase()
		const semantics = ['input', 'search', 'textbox', 'field', 'editor']

		const hasSemanticClass = semantics.some((s) => classNames.includes(s))
		const hasAriaRole = ['textbox', 'searchbox'].includes(el.getAttribute('role') || '')
		const hasPlaceholder = el.hasAttribute('placeholder') || classNames.includes('placeholder')

		// LCAP specific: u-input
		const isLCAPInput = classNames.includes('u-input')

		return hasSemanticClass || hasAriaRole || hasPlaceholder || isLCAPInput
	}

	async identifyFailureType(errorMessage: string): Promise<boolean> {
		const compositeKeywords = [
			'not interactable',
			'not visible',
			'pointer-events: none',
			'dropdown',
			'select',
			'undefined',
			'null',
			'not found',
			'not a select element',
			'custom component',
		]
		return compositeKeywords.some((k) => errorMessage.toLowerCase().includes(k))
	}

	/**
	 * Captured high-fidelity localized DOM for LLM to re-analyze components
	 */
	captureHighFidelityDOM(el: HTMLElement, includeSurroundings = true): string {
		if (!el || typeof el.cloneNode !== 'function') return ''

		// If we want surroundings, we take the parent but limit to a small scope
		const target = (includeSurroundings ? el.parentElement || el : el) as HTMLElement

		// Ensure target is a valid element that can be cloned
		if (!target || target.nodeType !== 1 || typeof target.cloneNode !== 'function') {
			return el.outerHTML || ''
		}

		try {
			// Clone and strip sensitive or noisy data if needed
			const clone = target.cloneNode(true) as HTMLElement

			// Remove scripts, styles, and SVG paths to keep it small for LLM
			clone.querySelectorAll('script, style, svg path').forEach((n) => n.remove())

			const html = clone.outerHTML
			// Trim if too long for LLM context (e.g. 5000 chars)
			return html.length > 5000 ? html.substring(0, 5000) + '... (truncated)' : html
		} catch (e) {
			console.error('[CompatSDK] Error capturing DOM context:', e)
			return el.outerHTML || ''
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

	/**
	 * Wait for a dropdown/popper to become visible.
	 * Enhanced with LCAP-specific selectors and spatial scoping.
	 */
	async waitForVisible(timeout = 1500, triggerElement?: HTMLElement): Promise<HTMLElement | null> {
		return new Promise((resolve) => {
			const startTime = Date.now()

			// Clean stale markers before detection
			document.querySelectorAll('[data-compat-active-popper="true"]').forEach((el) => {
				el.removeAttribute('data-compat-active-popper')
			})

			const check = () => {
				// Search for a wide range of floating UI patterns including LCAP-specific ones
				const candidates = document.querySelectorAll(
					'[class*="dropdown"], [class*="popover"], [class*="picker"], [class*="select"], ' +
						'[class*="popup"], [class*="floating"], [class*="overlay"], [class*="menu"], ' +
						'[class*="modal"], [class*="dialog"], ' +
						'[class*="m-popper"], [class*="popper"], [class*="select_wrap"]'
				)

				// Collect all visible floating candidates with scores for spatial proximity
				const scored: { element: HTMLElement; score: number }[] = []
				const triggerRect = triggerElement?.getBoundingClientRect()

				for (const el of Array.from(candidates)) {
					const element = el as HTMLElement
					const rect = element.getBoundingClientRect()
					if (rect.width <= 0 || rect.height <= 0 || !this.isElementVisible(element)) continue

					const style = window.getComputedStyle(element)
					const isFloating = ['absolute', 'fixed'].includes(style.position)
					const zIndex = parseInt(style.zIndex) || 0
					const isBodyChild = element.parentElement === document.body

					// Must be floating, high z-index, or body-level (teleported popper)
					if (!isFloating && zIndex <= 10 && !isBodyChild) continue

					let score = 0

					// Higher z-index = more likely the active popper
					score += Math.min(zIndex, 1000)

					// Spatial proximity to trigger: closer = better
					if (triggerRect) {
						const dx = Math.abs(rect.left - triggerRect.left)
						const dy = Math.abs(rect.top - triggerRect.bottom)
						const distance = Math.sqrt(dx * dx + dy * dy)
						// Invert distance: closer elements get higher scores
						score += Math.max(0, 500 - distance)
					}

					// LCAP popper class bonus
					const classNames = element.className.toLowerCase()
					if (classNames.includes('m-popper') || classNames.includes('u-select_popper')) {
						score += 200
					}
					if (classNames.includes('select_wrap') || classNames.includes('select_item')) {
						score += 100
					}

					scored.push({ element, score })
				}

				if (scored.length > 0) {
					// Pick the highest-scoring candidate
					scored.sort((a, b) => b.score - a.score)
					const best = scored[0].element
					best.setAttribute('data-compat-active-popper', 'true')
					return resolve(best)
				}

				if (Date.now() - startTime > timeout) {
					resolve(null)
				} else {
					requestAnimationFrame(check)
				}
			}
			check()
		})
	}
}

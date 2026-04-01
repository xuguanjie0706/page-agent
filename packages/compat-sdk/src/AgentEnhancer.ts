import { type PageAgentCore } from '@page-agent/core'
import { type PageController } from '@page-agent/page-controller'

import { Detector } from './Detector'
import { Executor } from './Executor'
import { Reporter } from './Reporter'
import { StrategyManager } from './StrategyManager'
import { CompatSDKConfig } from './types'

export const AgentEnhancer = {
	/**
	 * Enhance a PageAgent instance with self-healing capabilities.
	 */
	enhance(agent: PageAgentCore, config: CompatSDKConfig = {}): void {
		this.enhanceController(agent.pageController, config, agent)

		console.log('[CompatSDK] PageAgent enhanced with self-healing.')
	},

	/**
	 * Enhance a PageController instance with self-healing capabilities.
	 * Internal version with optional agent instance.
	 */
	enhanceController(
		controller: PageController,
		config: CompatSDKConfig = {},
		agent?: PageAgentCore
	): PageController {
		const originalController = controller
		const strategyManager = new StrategyManager(config)
		const detector = new Detector()
		const reporter = new Reporter(agent, config)
		const executor = new Executor(originalController)

		const proxy = new Proxy(originalController, {
			get(target, prop, receiver) {
				const value = Reflect.get(target, prop, receiver)

				if (typeof value === 'function') {
					// Intercept action methods
					if (['clickElement', 'inputText', 'selectOption'].includes(prop as string)) {
						return async (...args: any[]) => {
							let result: any
							try {
								const triggerIndex = args[0] as number
								const interactiveNode = (target as any).selectorMap.get(triggerIndex)
								const triggerElement = interactiveNode?.ref as HTMLElement | undefined

								// Defensive check for triggerElement
								const triggerSemantics =
									triggerElement && triggerElement.nodeType === 1
										? detector.processElement(triggerElement)
										: []

								if (triggerSemantics.length > 0) {
									console.log(`[CompatSDK] Component recognized: ${triggerSemantics.join(' ')}`)
								}

								result = await value.apply(target, args)

								// Detect if this is a non-native component failure
								const isNonNativeSelect =
									!result.success &&
									result.message &&
									result.message.includes('not a select element')
								const isNonNativeInput =
									!result.success &&
									result.message &&
									result.message.includes('not an input, textarea, or contenteditable')

								// For non-native select/input: skip dropdown detection, go straight to healing.
								// The dropdown can't be open yet because the native interaction was never attempted.
								if (isNonNativeSelect || isNonNativeInput) {
									console.log(
										`[CompatSDK] ⚠️ Non-native component detected: ${triggerElement?.tagName.toLowerCase()}. Bypassing dropdown check, starting direct healing...`
									)

									if (!triggerElement) return result

									const fingerprint = await detector.calculateFingerprint(
										triggerElement,
										null, // No dropdown visible yet
										prop as string
									)
									const rawHtmlContext = detector.captureHighFidelityDOM(triggerElement)
									const reason = `Compatibility: Element is a custom component (${triggerElement.tagName.toLowerCase()}), not a native ${isNonNativeSelect ? 'select' : 'input'}`

									// Query cached strategy
									let strategy = await strategyManager.getStrategy(fingerprint.fingerprint)

									// If no strategy, fall back to LLM generation
									if (!strategy) {
										console.log(
											'[CompatSDK] 🔍 Strategy not found. Requesting LLM repair sequence...'
										)
										console.log(`[CompatSDK] 📦 Context size: ${rawHtmlContext.length} bytes`)

										const sequence = await reporter.generateSequenceWithLLM(
											{
												...fingerprint,
												triggerIndex,
											} as any,
											args,
											reason,
											rawHtmlContext
										)

										if (sequence && sequence.length > 0) {
											strategy = {
												id: `temp_${Date.now()}`,
												matcher: {
													triggerClassNames: fingerprint.meta.triggerSemanticClasses,
													dropdownSelector: fingerprint.meta.dropdownSemanticClasses[0],
													failedAction: prop as string,
												},
												steps: sequence,
											}
										}
									}

									// Execute strategy
									if (strategy) {
										console.log(`[CompatSDK] ⚡ Executing strategy: ${strategy.id}`)
										const healResult = await executor.execute(strategy, {
											triggerIndex,
											expectedText: args[1],
										})

										await reporter.report(fingerprint, strategy, healResult)

										if (healResult.success) {
											console.log('[CompatSDK] ✅ Healing SUCCESSFUL!')
											return {
												success: true,
												message: `[Healed] ${healResult.trace.map((t) => t.message).join(' -> ')}`,
											}
										} else {
											console.log('[CompatSDK] ❌ Healing failed:', healResult.trace)
										}
									}

									return result
								}

								// --- Standard flow for other composite component failures ---

								// Check for "Silent Failure": Action returned success but no dropdown appeared
								let dropdown = await detector.waitForVisible(400, triggerElement)
								const isLikelyComposite =
									prop === 'selectOption' ||
									(prop === 'inputText' &&
										triggerElement &&
										detector.isInputish(triggerElement as HTMLElement)) ||
									triggerSemantics.some(
										(s: string) => s.includes('select') || s.includes('dropdown')
									) ||
									triggerSemantics.length > 0 ||
									(triggerElement && detector.isSelectish(triggerElement as HTMLElement))

								try {
									if (result.success && isLikelyComposite && !dropdown) {
										// Wait a bit more for slow LCAP components
										dropdown = await detector.waitForVisible(600, triggerElement)
									}
								} finally {
									// Logic moved to end of healing block
								}

								if (!result.success || (isLikelyComposite && !dropdown)) {
									const reason = !result.success
										? `Action failed: ${result.message}`
										: 'Silent failure: No dropdown appeared'

									console.log(
										`[CompatSDK] ⚠️ Potential failure detected: ${reason}. Starting healing flow...`
									)

									// 1. Identify failure type
									const isCompositeFailure = !result.success
										? await detector.identifyFailureType(result.message)
										: true // Silent failure on suspected component is always worth a try

									if (!isCompositeFailure) return result

									// 2. Only abort for silent failures if no dropdown appeared
									if (result.success && !dropdown) {
										console.log(
											'[CompatSDK] No floating layer detected. Silent failure healed aborted.'
										)
										return result
									}

									// 3. Extract fingerprint & Capture high-fidelity DOM
									if (!triggerElement) return result
									const fingerprint = await detector.calculateFingerprint(
										triggerElement,
										dropdown,
										prop as string
									)
									const rawHtmlContext = detector.captureHighFidelityDOM(triggerElement)

									// 4. Query strategy
									let strategy = await strategyManager.getStrategy(fingerprint.fingerprint)

									// 5. If no strategy, fall back to LLM generation
									if (!strategy) {
										console.log(
											'[CompatSDK] 🔍 Strategy not found. Requesting LLM repair sequence...'
										)
										console.log(`[CompatSDK] 📦 Context size: ${rawHtmlContext.length} bytes`)

										const sequence = await reporter.generateSequenceWithLLM(
											{
												...fingerprint,
												triggerIndex,
											} as any,
											args,
											reason,
											rawHtmlContext
										)

										if (sequence && sequence.length > 0) {
											strategy = {
												id: `temp_${Date.now()}`,
												matcher: {
													triggerClassNames: fingerprint.meta.triggerSemanticClasses,
													dropdownSelector: fingerprint.meta.dropdownSemanticClasses[0],
													failedAction: prop as string,
												},
												steps: sequence,
											}
										}
									}

									// 6. Execute strategy
									if (strategy) {
										console.log(`[CompatSDK] ⚡ Executing strategy: ${strategy.id}`)
										const healResult = await executor.execute(strategy, {
											triggerIndex,
											expectedText: args[1], // For selectOption or inputText
										})

										// 7. Report result
										await reporter.report(fingerprint, strategy, healResult)

										if (healResult.success) {
											console.log('[CompatSDK] ✅ Healing SUCCESSFUL!')
											return {
												success: true,
												message: `[Healed] ${healResult.trace.map((t) => t.message).join(' -> ')}`,
											}
										} else {
											console.log('[CompatSDK] ❌ Healing failed.')
										}
									}
								}
							} catch (e) {
								console.error('[CompatSDK] Critical error in enhancement flow:', e)
								// ALWAYS fallback to original action if something crashes
								if (!result) {
									result = await value.apply(target, args)
								}
							}

							return result
						}
					}

					// Bind other methods to target to preserve "this" context (important for EventTarget)
					return value.bind(target)
				}

				return value
			},
		})

		// In extension context, we may need to replace the reference in the caller.
		// For PageAgent, we replace its property.
		if (agent) {
			Object.defineProperty(agent, 'pageController', {
				value: proxy,
				configurable: true,
				enumerable: true,
				writable: false,
			})
		}

		console.log('[CompatSDK] Controller enhanced with self-healing.')
		return proxy
	},

	/**
	 * Update the configuration of an enhanced controller.
	 */
	updateConfig(controller: PageController, config: CompatSDKConfig): void {
		// This is a placeholder for future implementation if we need to store
		// strategy managers/reporters in a WeakMap.
		// For now, most configs are static or handled by the initial enhancement.
		console.log('[CompatSDK] Configuration updated:', config)
	},
}

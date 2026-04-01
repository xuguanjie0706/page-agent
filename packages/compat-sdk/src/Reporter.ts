import { LLM, type Tool } from '@page-agent/llms'
import { z } from 'zod/v4'

import {
	CompatSDKConfig,
	Fingerprint,
	Strategy,
	StrategyExecutionResult,
	StrategyStep,
} from './types'

const HEALER_PROMPT = `
You are a Web UI Interaction Specialist. Your task is to generate a repair action sequence for a composite component (like a dropdown) that just failed a native interaction.

Available Primitives:
- click(target: { type: 'index' | 'selector', value: string | number })
- waitForVisible(target: { type: 'selector', value: string }, timeout: number)
- clickByText(target: { type: 'selector', value: string }, text: string)
- verifyValue(target: { type: 'index' | 'selector', value: string | number }, expected: string)
- openDropdown(target: { type: 'index' | 'selector', value: string | number }, timeout: number)

Variables available:
- {{triggerIndex}}: The index of the element that triggered the component.
- {{expectedText}}: The text value the agent wanted to select or input.

IMPORTANT LCAP/Vue Component Patterns:
- Custom select components (u-select, el-select, ant-select) are div-based, NOT native <select> elements.
- Their dropdown poppers (m-popper, el-popper, ant-select-dropdown) are often TELEPORTED to document.body, not inside the trigger.
- To interact: First CLICK the trigger to open the dropdown, then find the option by TEXT.
- The clickByText primitive searches body-level poppers automatically, so use "body" or a popper selector as the target.
- After clicking an option, verify the value changed on the trigger element.

Example Sequence for custom div select (e.g. u-select, LCAP select):
[
  { "action": "openDropdown", "target": { "type": "index", "value": "{{triggerIndex}}" }, "timeout": 1500 },
  { "action": "clickByText", "target": { "type": "selector", "value": "body" }, "text": "{{expectedText}}" },
  { "action": "verifyValue", "target": { "type": "index", "value": "{{triggerIndex}}" }, "expected": "{{expectedText}}" }
]

Alternative Sequence (if openDropdown is not available):
[
  { "action": "click", "target": { "type": "index", "value": "{{triggerIndex}}" } },
  { "action": "waitForVisible", "target": { "type": "selector", "value": "[class*='popper'], [class*='dropdown'], [class*='select_wrap']" }, "timeout": 1500 },
  { "action": "clickByText", "target": { "type": "selector", "value": "body" }, "text": "{{expectedText}}" },
  { "action": "verifyValue", "target": { "type": "index", "value": "{{triggerIndex}}" }, "expected": "{{expectedText}}" }
]

Example Sequence for custom div input (e.g. u-input):
[
  { "action": "inputText", "target": { "type": "index", "value": "{{triggerIndex}}" }, "text": "{{expectedText}}" }
]

Output ONLY a JSON array of StrategySteps. Analyze the provided DOM context and semantic classes carefully.
`.trim()

export class Reporter {
	private llm?: LLM
	private config: CompatSDKConfig

	constructor(agent: any, config: CompatSDKConfig) {
		this.config = config
		// LLM is optional if onLLMRequest is provided (extension context)
		if (config.onLLMRequest) return

		const llmConfig = config.llmConfig || (agent && agent.config)
		if (llmConfig) {
			this.llm = new LLM(llmConfig)
		}
	}

	/**
	 * Generate a repair sequence using side-LLM
	 */
	async generateSequenceWithLLM(
		fingerprint: Fingerprint,
		args: any[],
		error: string,
		rawHtmlContext?: string
	): Promise<StrategyStep[]> {
		if (this.config.onLLMRequest) {
			return this.config.onLLMRequest({
				triggerIndex: args[0],
				fingerprint,
				failedAction: fingerprint.meta.failedAction,
				errorMessage: error,
				rawHtmlContext,
				expectedText: args[1],
			})
		}

		if (!this.llm) {
			console.error('[CompatSDK] No LLM available for repair generation')
			return []
		}
		const userPrompt = `
Failed Action: ${fingerprint.meta.failedAction}
Trigger Element Index: ${args[0]}
Expected Value/Text: ${args[1]}
Error Message: ${error}

Trigger Semantic Classes: ${fingerprint.meta.triggerSemanticClasses.join(', ')}
Dropdown Semantic Classes: ${fingerprint.meta.dropdownSemanticClasses.join(', ')}
Detected Library Prefix: ${fingerprint.meta.detectedPrefix}

${rawHtmlContext ? `Real DOM Context:\n\`\`\`html\n${rawHtmlContext}\n\`\`\`` : ''}

Please analyze the provided DOM context and semantic classes to generate a high-precision repair sequence.
Focus on:
1. The trigger element's class names to understand the component type
2. Whether the dropdown/popper is inline or teleported to body
3. The exact text format of the options (including spaces, units like 年/月)
`.trim()

		const sequenceTool: Tool<any, string> = {
			description: 'Generate a sequence of actions for component repair',
			inputSchema: z.object({
				steps: z.array(
					z.object({
						action: z.enum([
							'click',
							'waitForVisible',
							'clickByText',
							'verifyValue',
							'openDropdown',
							'inputText',
						]),
						target: z.object({
							type: z.enum(['index', 'selector']),
							value: z.union([z.string(), z.number()]),
						}),
						text: z.string().optional(),
						timeout: z.number().optional(),
						expected: z.string().optional(),
					})
				),
			}),
			execute: async (input: { steps: StrategyStep[] }) => JSON.stringify(input.steps),
		}

		try {
			const result = await this.llm.invoke(
				[
					{ role: 'system', content: HEALER_PROMPT },
					{ role: 'user', content: userPrompt },
				],
				{ generate_sequence: sequenceTool },
				new AbortController().signal,
				{ toolChoiceName: 'generate_sequence' }
			)

			if (result.toolCall?.args?.steps) {
				return result.toolCall.args.steps as StrategyStep[]
			}

			return []
		} catch (e: any) {
			console.error('[CompatSDK] LLM sequence generation failed:', e)

			// Fallback: If LLM ignores tool call and outputs text, it triggers NO_TOOL_CALL error
			if (e.rawResponse?.choices?.[0]?.message?.content) {
				const content = e.rawResponse.choices[0].message.content
				const match = content.match(/\[\s*\{.*\}\s*\]/s)
				if (match) {
					try {
						return JSON.parse(match[0]) as StrategyStep[]
					} catch (parseErr) {
						// Ignore JSON parse error and fall through
					}
				}
			}

			return []
		}
	}

	/**
	 * Report failure and healing result to center service
	 */
	async report(
		fingerprint: Fingerprint,
		strategy: Strategy,
		result: StrategyExecutionResult
	): Promise<void> {
		if (!this.config.reportUrl) return

		const body = {
			fingerprint: fingerprint.fingerprint,
			failedAction: fingerprint.meta.failedAction,
			steps: strategy.steps,
			result: result.success ? 'success' : 'failure',
			metrics: {
				llmFallback: strategy.id.startsWith('temp_'),
				repairResult: result.success ? 'success' : 'failure',
				strategyId: strategy.id,
			},
			trace: result.trace,
		}

		try {
			await fetch(`${this.config.reportUrl}/report`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-App-Key': this.config.appKey || '',
				},
				body: JSON.stringify(body),
			})
		} catch (error) {
			console.error('[CompatSDK] Failed to report to center service:', error)
		}
	}
}

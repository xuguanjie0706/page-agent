import { type AgentConfig } from '@page-agent/core'

/**
 * Strategy step definition
 */
export interface StrategyStep {
	action: string
	target: {
		type: 'index' | 'selector' | 'text'
		value: string | number
	}
	text?: string
	timeout?: number
	expected?: string
}

/**
 * Component Strategy
 */
export interface Strategy {
	id: string
	matcher: {
		triggerClassNames: string[]
		dropdownSelector?: string
		failedAction: string
		libraryHint?: string
	}
	steps: StrategyStep[]
	meta?: {
		source: 'llm_generated' | 'human_authored' | 'llm_verified'
		confidence: number
		status: 'active' | 'deprecated' | 'pending_review'
		version: string
		testedOn?: string[]
		createdAt?: string
		reviewedBy?: string
	}
}

/**
 * Component Fingerprint
 */
export interface Fingerprint {
	fingerprint: string
	confidence: 'high' | 'medium' | 'low'
	modifiers: string[]
	meta: {
		triggerSemanticClasses: string[]
		dropdownSemanticClasses: string[]
		failedAction: string
		detectedPrefix: string
	}
}

/**
 * SDK Configuration
 */
export interface CompatSDKConfig {
	/** URL for reporting and strategy fetching */
	reportUrl?: string
	/** API Key for authentication */
	appKey?: string
	/** Threshold for auto-healing LLM confidence */
	autoHealThreshold?: number
	/** Whether to use PageAgent's LLM or a custom config */
	llmConfig?: AgentConfig
	/** Callback for LLM sequence generation (needed for extension context) */
	onLLMRequest?: (data: LLMRequestData) => Promise<StrategyStep[]>
}

/**
 * Data needed for LLM sequence generation
 */
export interface LLMRequestData {
	triggerIndex: number
	fingerprint: Fingerprint
	failedAction: string
	errorMessage?: string
	rawHtmlContext?: string // Captured real DOM for high-precision repair
	expectedText?: string
}

/**
 * Execution result of a strategy
 */
export interface StrategyExecutionResult {
	success: boolean
	error?: string
	trace: {
		step: StrategyStep
		status: 'success' | 'failure'
		message?: string
	}[]
}

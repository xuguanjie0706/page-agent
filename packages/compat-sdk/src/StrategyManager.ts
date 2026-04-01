import { CompatSDKConfig, Strategy } from './types'

export class StrategyManager {
	private memoryCache = new Map<string, Strategy>()
	private config: CompatSDKConfig

	constructor(config: CompatSDKConfig) {
		this.config = config
	}

	/**
	 * Get strategy by fingerprint
	 */
	async getStrategy(fingerprint: string): Promise<Strategy | null> {
		// 1. Check memory cache
		if (this.memoryCache.has(fingerprint)) {
			return this.memoryCache.get(fingerprint)!
		}

		// 2. Fetch from remote service
		if (this.config.reportUrl) {
			try {
				const response = await fetch(
					`${this.config.reportUrl}/strategy?fingerprint=${fingerprint}`,
					{
						headers: {
							'X-App-Key': this.config.appKey || '',
						},
					}
				)

				if (response.ok) {
					const strategy = (await response.json()) as Strategy
					this.memoryCache.set(fingerprint, strategy)
					return strategy
				}
			} catch (error) {
				console.error('[CompatSDK] Failed to fetch strategy from remote:', error)
			}
		}

		return null
	}

	/**
	 * Cache a strategy locally
	 */
	cacheStrategy(fingerprint: string, strategy: Strategy): void {
		this.memoryCache.set(fingerprint, strategy)
	}
}

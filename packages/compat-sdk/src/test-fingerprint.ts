import { Detector } from '../src/Detector'

/**
 * Simulation of browser environment for Fingerprint Algorithm verification
 */
async function testFingerprint() {
	console.log('--- Testing Fingerprint Algorithm ---')

	// Mocking DOM globals
	;(global as any).window = {
		crypto: {
			subtle: {
				digest: async (algo: string, data: Uint8Array) => {
					return Buffer.from(data).reverse().subarray(0, 20) // Dummy hash
				},
			},
		},
		location: { href: 'http://localhost' },
		getComputedStyle: () => ({ display: 'block', zIndex: '2000' }),
	}
	;(global as any).TextEncoder = class {
		encode(s: string) {
			return Buffer.from(s)
		}
	}
	;(global as any).document = {
		querySelectorAll: (selector: string) => {
			if (selector === '*') {
				return [
					{ classList: ['el-select', 'el-input', 'el-select--large'] },
					{ classList: ['el-dropdown', 'el-popper'] },
					{ classList: ['el-button', 'is-disabled'] },
				]
			}
			return []
		},
		querySelector: () => null,
	}

	const detector = new Detector()

	// Mock Elements
	const mockTrigger = {
		classList: ['el-select', 'el-select__wrapper', 'custom-biz-class', 'is-opened'],
		tagName: 'DIV',
	} as any

	const mockDropdown = {
		classList: ['el-select-dropdown', 'el-popper', 'is-light'],
		tagName: 'DIV',
	} as any

	const fp = await detector.calculateFingerprint(mockTrigger, mockDropdown, 'clickElement')

	console.log('Resulting Fingerprint:', JSON.stringify(fp, null, 2))

	// Assertions (manual for now)
	const triggerSemantics = fp.meta.triggerSemanticClasses
	const dropdownSemantics = fp.meta.dropdownSemanticClasses

	console.log('Trigger Semantics (should be [select, select__wrapper]):', triggerSemantics)
	console.log('Dropdown Semantics (should be [select-dropdown]):', dropdownSemantics)

	if (
		triggerSemantics.includes('select') &&
		!triggerSemantics.includes('is-opened') &&
		!triggerSemantics.includes('custom-biz-class')
	) {
		console.log('✅ Fingerprint Noise Filtering Passed')
	} else {
		console.log('❌ Fingerprint Noise Filtering Failed')
	}
}

testFingerprint().catch(console.error)

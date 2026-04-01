// Simple JS verification for Fingerprint Algorithm
const crypto = require('crypto')

class Detector {
	sessionPrefixes = new Set()

	constructor(prefixes = []) {
		prefixes.forEach((p) => this.sessionPrefixes.add(p))
	}

	async calculateFingerprint(trigger, dropdown, failedAction) {
		const triggerSemantics = this.processElement(trigger)
		const dropdownSemantics = this.processElement(dropdown)

		const rawString = `${triggerSemantics.join(',')}|${dropdownSemantics.join(',')}|${failedAction}`
		const hashValue = crypto.createHash('sha1').update(rawString).digest('hex')

		return {
			fingerprint: `vue:${hashValue}`,
			meta: {
				triggerSemanticClasses: triggerSemantics,
				dropdownSemanticClasses: dropdownSemantics,
				failedAction,
			},
		}
	}

	processElement(el) {
		const classNames = el.classList
		const semanticClasses = []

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

			if (
				!processed.includes('--') &&
				!processed.startsWith('is-') &&
				!processed.startsWith('has-') &&
				!processed.startsWith('not-')
			) {
				if (foundPrefix) {
					semanticClasses.push(processed)
				}
			}
		})

		return semanticClasses.sort()
	}
}

async function verify() {
	const detector = new Detector(['el', 'ant'])

	const mockTrigger = {
		classList: ['el-select', 'el-select__wrapper', 'custom-biz-class', 'is-opened'],
	}

	const mockDropdown = {
		classList: ['el-select-dropdown', 'el-popper', 'is-light'],
	}

	const fp = await detector.calculateFingerprint(mockTrigger, mockDropdown, 'clickElement')
	console.log('Resulting Fingerprint:', JSON.stringify(fp, null, 2))

	if (
		fp.meta.triggerSemanticClasses.length === 2 &&
		fp.meta.triggerSemanticClasses.includes('select')
	) {
		console.log('✅ Fingerprint Extraction Logic Verified')
	} else {
		console.log('❌ Fingerprint Extraction Logic Failed', fp.meta.triggerSemanticClasses)
		process.exit(1)
	}
}

verify().catch(console.error)

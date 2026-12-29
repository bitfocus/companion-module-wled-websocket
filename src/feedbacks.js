import { combineRgb } from '@companion-module/base'

// Default look for boolean feedbacks when they are true
const activeStyle = { bgcolor: combineRgb(0, 204, 0), color: combineRgb(255, 255, 255) }

export function setupFeedbacks(instance) {
	instance.setFeedbackDefinitions({
		powerState: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Is on',
			description: 'True when the led is turned on, false when it is not.',
			options: [],
			callback: (feedback, context) => {
				return instance.isOn
			},
		},
		segPowerState: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Segment is on',
			description: 'True when the selected segment is turned on, false when it is not.',
			options: [instance.getSegmentOption()],
			callback: (feedback, context) => {
				return instance.getSegment(feedback.options.selectedSegment)?.on === true
			},
		},
		brightness: {
			type: 'advanced',
			name: 'Brightness',
			description: 'Returns the current brightness (0-255)',
			options: [],
			callback: (feedback, context) => {
				return { text: String(instance.brightness) }
			},
		},
		segBrightness: {
			type: 'advanced',
			name: 'Segment Brightness',
			description: 'Returns the current brightness of a segment(0-255)',
			options: [instance.getSegmentOption()],
			callback: (feedback, context) => {
				const segment = instance.getSegment(feedback.options.selectedSegment)
				if (segment?.bri !== undefined) {
					return { text: String(segment.bri) }
				}
				return {}
			},
		},
		segFxParam: {
			type: 'advanced',
			name: 'Segment Effect Parameter',
			description: 'Returns the current state of defined effect parameter in a segment (0-255)',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Parameter',
					id: 'selectedParameter',
					default: 'sx',
					choices: [
						{ id: 'sx', label: 'Speed' },
						{ id: 'ix', label: 'Intensity' },
						{ id: 'c1', label: 'Custom Slider 1' },
						{ id: 'c2', label: 'Custom Slider 2' },
						{ id: 'c3', label: 'Custom Slider 3' },
					],
				},
			],
			callback: (feedback, context) => {
				const segment = instance.getSegment(feedback.options.selectedSegment)
				const value = segment?.[feedback.options.selectedParameter]
				if (value !== undefined) {
					return { text: String(value) }
				}
				return {}
			},
		},
		segColor: {
			type: 'advanced',
			name: 'Segment Color',
			description: 'Returns the current color of defined segment',
			options: [instance.getSegmentOption()],
			callback: (feedback, context) => {
				const colorArray = instance.getSegment(feedback.options.selectedSegment)?.col?.[0]
				if (Array.isArray(colorArray)) {
					return { bgcolor: combineRgb(colorArray[0], colorArray[1], colorArray[2]) }
				}
				return {}
			},
		},
		segEffect: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Segment effect is',
			description: 'True when the selected segment is running the selected effect',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Effect',
					id: 'effect',
					default: 0,
					choices: instance.getEffectChoices(),
					allowCustom: true,
					regex: '/^\\d+$/',
				},
			],
			callback: (feedback) => {
				const segment = instance.getSegment(feedback.options.selectedSegment)
				return segment !== undefined && segment.fx === Number(feedback.options.effect)
			},
		},
		presetActive: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Preset is active',
			description: 'True when the selected preset is the one currently loaded',
			options: [
				{
					type: 'dropdown',
					label: 'Preset',
					id: 'preset',
					default: 1,
					choices: instance.getPresetChoices(),
					allowCustom: true,
					regex: '/^\\d+$/',
				},
			],
			callback: (feedback) => {
				// A running playlist reports its current entry as the preset, and itself as the playlist
				const preset = Number(feedback.options.preset)
				return instance.state?.ps === preset || (preset > 0 && instance.state?.pl === preset)
			},
		},
		playlistRunning: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Playlist is running',
			description: 'True when a playlist is running: any playlist, or the selected one',
			options: [
				{
					type: 'dropdown',
					label: 'Playlist',
					id: 'playlist',
					default: 'any',
					choices: [{ id: 'any', label: 'Any playlist' }, ...instance.getPlaylistChoices()],
					allowCustom: true,
				},
			],
			callback: (feedback) => {
				const running = instance.state?.pl
				if (running === undefined || running < 0) return false
				return feedback.options.playlist === 'any' || running === Number(feedback.options.playlist)
			},
		},
		nightLightOn: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Night light is on',
			description: 'True while the night light timer is running',
			options: [],
			callback: () => {
				return instance.state?.nl?.on === true
			},
		},
		segOption: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Segment freeze / reverse / mirror is on',
			description: 'True when the selected option is on for the segment',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Option',
					id: 'option',
					default: 'frz',
					choices: [
						{ id: 'frz', label: 'Freeze' },
						{ id: 'rev', label: 'Reverse' },
						{ id: 'mi', label: 'Mirror' },
					],
				},
			],
			callback: (feedback) => {
				return instance.getSegment(feedback.options.selectedSegment)?.[feedback.options.option] === true
			},
		},
		syncState: {
			type: 'boolean',
			defaultStyle: activeStyle,
			name: 'Sync is on',
			description: 'True when this WLED sends or receives sync changes',
			options: [
				{
					type: 'dropdown',
					label: 'Direction',
					id: 'direction',
					default: 'send',
					choices: [
						{ id: 'send', label: 'Sending' },
						{ id: 'recv', label: 'Receiving' },
					],
				},
			],
			callback: (feedback) => {
				return instance.state?.udpn?.[feedback.options.direction] === true
			},
		},
		liveDataOverride: {
			type: 'boolean',
			defaultStyle: { bgcolor: combineRgb(204, 0, 0), color: combineRgb(255, 255, 255) },
			name: 'Live Data Override',
			description:
				'True when live data override is enabled (whether temporary, or until reboot), false when it is not.',
			options: [],
			callback: (feedback, context) => {
				return !!instance.lor
			},
		},
	})
}

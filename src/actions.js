// Converts a resolved option value to a number. Returns undefined (and logs why) when an
// expression or variable produced something that isn't a number, so no command is sent.
function numberOption(instance, value, label) {
	const number = Number(value)
	if (value === '' || value === null || value === undefined || !Number.isFinite(number)) {
		instance.log('warn', `Invalid ${label} "${value}", command not sent`)
		return undefined
	}
	return number
}

// WLED accepts "t" to toggle a power state on the device itself
function targetPowerState(selectedState) {
	return selectedState == 0 ? true : selectedState == 1 ? false : 't'
}

const brightnessOptions = [
	{
		type: 'dropdown',
		label: 'Mode',
		id: 'mode',
		default: 'set',
		disableAutoExpression: true,
		choices: [
			{ id: 'set', label: 'Set to value' },
			{ id: 'inc', label: 'Increase by' },
			{ id: 'dec', label: 'Decrease by' },
		],
	},
	{
		type: 'dropdown',
		label: 'Unit',
		id: 'unit',
		default: 'percent',
		disableAutoExpression: true,
		choices: [
			{ id: 'percent', label: 'Percent (0-100)' },
			{ id: 'raw', label: 'WLED value (0-255)' },
		],
	},
	{
		type: 'number',
		label: 'Brightness (%)',
		id: 'targetPercent',
		default: 50,
		min: 0,
		max: 100,
		clampValues: true,
		isVisibleExpression: `$(options:unit) == 'percent'`,
	},
	{
		type: 'number',
		label: 'Brightness (0-255)',
		id: 'targetBrightness',
		default: 127,
		min: 0,
		max: 255,
		clampValues: true,
		asInteger: true,
		isVisibleExpression: `$(options:unit) == 'raw'`,
	},
	{
		type: 'checkbox',
		label: 'Allow dimming to off',
		id: 'allowOff',
		default: false,
		tooltip: 'When decreasing, let the brightness reach 0, which turns the lights off',
		isVisibleExpression: `$(options:mode) == 'dec'`,
	},
]

// Builds the WLED brightness value for the whole device, or for the segment at the given index.
// Returns undefined when nothing should be sent.
function brightnessValue(instance, options, segment) {
	const percent = options.unit === 'percent'
	let value = numberOption(instance, percent ? options.targetPercent : options.targetBrightness, 'brightness')
	if (value === undefined) return undefined
	// Anything above 0% is at least 1, so a very low percentage doesn't turn the lights off
	if (percent && value > 0) value = Math.max(1, Math.round((value / 100) * 255))
	const key = segment === undefined ? '' : `segment ${segment} `
	const reported = segment === undefined ? instance.brightness : instance.getSegment(segment)?.bri
	const isOn = instance.latest(`${key}on`, segment === undefined ? instance.isOn : instance.getSegment(segment)?.on)
	const current = instance.latest(`${key}bri`, reported) ?? 0
	if (options.mode !== 'inc' && options.mode !== 'dec') {
		instance.expect(`${key}bri`, value)
		instance.expect(`${key}on`, value > 0)
		return value
	}
	if (!value) return undefined
	if (options.mode === 'inc') {
		instance.expect(`${key}bri`, Math.min(255, (isOn ? current : 0) + value))
		instance.expect(`${key}on`, true)
		return `~${value}`
	}
	// WLED turns the lights on for any brightness above 0, so dimming lights that are off would light them
	if (!isOn) return undefined
	const target = Math.max(options.allowOff ? 0 : 1, current - value)
	instance.expect(`${key}bri`, target)
	instance.expect(`${key}on`, target > 0)
	if (options.allowOff) return `~-${value}`
	// "min~max~step" makes WLED itself stop at 1. Before 0.15.1 WLED read that as "set to min" here,
	// so older versions get the resulting brightness instead.
	return instance.supportsStepLimits ? `1~255~-${value}` : target
}

// Splits a color picker number (0xRRGGBB) into [r, g, b]
function splitColor(color) {
	const value = Number(color)
	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

export function setupActions(instance) {
	// The segment an action is for. Logs why nothing is sent when it doesn't exist.
	const findSegment = (action) => {
		const segment = instance.getSegment(action.options.selectedSegment)
		if (!segment) {
			instance.log('warn', `Segment ${action.options.selectedSegment} not found (0 is the first), command not sent`)
		}
		return segment
	}

	instance.setActionDefinitions({
		setState: {
			name: 'Turn On / Turn Off / Toggle',
			description: 'Set the power state of the WLED controller',
			options: [
				{
					type: 'dropdown',
					label: 'State',
					id: 'selectedState',
					default: 0,
					disableAutoExpression: true,
					choices: [
						{ id: 0, label: 'Turn On' },
						{ id: 1, label: 'Turn Off' },
						{ id: 2, label: 'Toggle' },
					],
				},
			],
			callback: async (action) => {
				const on = targetPowerState(action.options.selectedState)
				instance.expect('on', on === 't' ? !instance.latest('on', instance.isOn) : on)
				instance.send({ on })
			},
		},
		setSegState: {
			name: 'Turn On / Turn Off / Toggle Segment',
			description: 'Set the power state of a segment',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'State',
					id: 'selectedState',
					default: 0,
					disableAutoExpression: true,
					choices: [
						{ id: 0, label: 'Turn On' },
						{ id: 1, label: 'Turn Off' },
						{ id: 2, label: 'Toggle' },
					],
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				const segment = Number(action.options.selectedSegment)
				const on = targetPowerState(action.options.selectedState)
				const key = `segment ${segment} on`
				instance.expect(key, on === 't' ? !instance.latest(key, instance.getSegment(segment).on) : on)
				instance.send({ seg: { id: instance.getSegmentId(segment), on } })
			},
		},
		setBrightness: {
			name: 'Set Brightness',
			description: 'Set, increase or decrease the brightness of the WLED controller',
			options: brightnessOptions,
			callback: async (action) => {
				const bri = brightnessValue(instance, action.options)
				if (bri === undefined) return
				instance.send({ bri })
			},
		},
		setSegBrightness: {
			name: 'Set Segment Brightness',
			description: 'Set, increase or decrease the brightness of a segment',
			options: [instance.getSegmentOption(), ...brightnessOptions],
			callback: async (action) => {
				if (!findSegment(action)) return
				const bri = brightnessValue(instance, action.options, Number(action.options.selectedSegment))
				if (bri === undefined) return
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						bri,
					},
				})
			},
		},
		setSegColor: {
			name: 'Set Segment Color',
			description: 'Set one of the colors of a segment',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Color slot',
					id: 'slot',
					default: 0,
					choices: [
						{ id: 0, label: 'Primary' },
						{ id: 1, label: 'Secondary' },
						{ id: 2, label: 'Tertiary' },
					],
				},
				{
					type: 'colorpicker',
					label: 'Color',
					id: 'color',
					default: 0x808080,
					returnType: 'number',
				},
				{
					type: 'checkbox',
					label: 'Set white channel',
					id: 'setWhite',
					default: false,
					disableAutoExpression: true,
					tooltip: 'For RGBW strips. When off, the current white value is kept',
				},
				{
					type: 'number',
					label: 'White (0-255)',
					id: 'white',
					min: 0,
					max: 255,
					clampValues: true,
					asInteger: true,
					default: 0,
					isVisibleExpression: '$(options:setWhite)',
				},
			],
			callback: async (action) => {
				const segment = findSegment(action)
				if (!segment) return
				const slot = Number(action.options.slot) || 0
				const color = numberOption(instance, action.options.color, 'color')
				const white = action.options.setWhite ? numberOption(instance, action.options.white, 'white') : undefined
				if (color === undefined || (action.options.setWhite && white === undefined)) return
				const key = `segment ${Number(action.options.selectedSegment)} white ${slot}`
				const currentWhite = instance.latest(key, segment.col?.[slot]?.[3])
				const newWhite = white ?? currentWhite
				if (newWhite !== undefined) instance.expect(key, newWhite)
				// WLED leaves a color alone when it is sent as an empty list, so only this slot changes
				const col = Array.from({ length: slot }, () => [])
				col.push([...splitColor(color), ...(newWhite === undefined ? [] : [newWhite])])
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						col: col,
					},
				})
			},
			learn: (action) => {
				const slot = Number(action.options.slot) || 0
				const current = instance.getSegment(action.options.selectedSegment)?.col?.[slot]
				if (!Array.isArray(current)) return undefined
				const learned = { color: (current[0] << 16) | (current[1] << 8) | current[2] }
				if (current.length > 3) {
					learned.white = current[3]
				}
				return learned
			},
		},
		setSegEffectParams: {
			name: 'Set Segment Effect Parameter',
			description: 'Set a effect parameter of a segment',
			options: [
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
				{
					type: 'dropdown',
					label: 'Mode',
					id: 'selectedMode',
					default: '',
					choices: [
						{ id: '', label: 'Set to value' },
						{ id: '~', label: 'Increment by' },
						{ id: '~-', label: 'Decrement by' },
					],
				},
				instance.getSegmentOption(),
				{
					type: 'number',
					label: 'Parameter Value',
					id: 'targetParamValue',
					default: 127,
					min: 0,
					max: 255,
					clampValues: true,
					asInteger: true,
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				const value = numberOption(instance, action.options.targetParamValue, 'parameter value')
				if (value === undefined) return
				// Older saved actions may have a mode of 0, which means "Set to value"
				const mode = action.options.selectedMode || ''
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						[action.options.selectedParameter]: mode ? mode + value : value,
					},
				})
			},
		},
		setLiveOverride: {
			name: 'Live Data Override',
			description: 'Control whether realtime sources (i.e. DDP, DMX, etc) may take over the WLED controller',
			options: [
				{
					type: 'dropdown',
					label: 'Mode',
					id: 'mode',
					default: 'toggle',
					disableAutoExpression: true,
					choices: [
						{ id: 'allow', label: 'Allow live data (0)' },
						{ id: 'block', label: 'Block live data (1)' },
						{ id: 'blockReboot', label: 'Block live data until controller reboot (2)' },
						{ id: 'toggle', label: 'Toggle allow / block (0 <-> 1)' },
					],
				},
			],
			callback: async (action) => {
				const modes = { allow: 0, block: 1, blockReboot: 2 }
				const lor = action.options.mode === 'toggle' ? (instance.lor === 0 ? 1 : 0) : modes[action.options.mode]
				instance.send({
					lor: lor,
					// WLED doesn't send the updated state to the websocket upon updating lor; setting "v" to true tells it to return the state manually
					v: true,
				})
			},
		},
		setSegEffect: {
			name: 'Set Segment Effect',
			description: 'Set the effect of a segment',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Effect',
					id: 'effect',
					default: 0,
					choices: instance.getEffectChoices(),
					// The names come from the device, so effects can also be entered by number
					allowCustom: true,
					regex: '/^\\d+$/',
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						fx: Number(action.options.effect),
					},
				})
			},
			learn: (action) => {
				const segment = instance.getSegment(action.options.selectedSegment)
				if (!segment) return undefined
				return { effect: segment.fx }
			},
		},
		setSegPalette: {
			name: 'Set Segment Palette',
			description: 'Set the color palette of a segment',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Palette',
					id: 'palette',
					default: 0,
					choices: instance.getPaletteChoices(),
					// The names come from the device, so palettes can also be entered by number
					allowCustom: true,
					regex: '/^\\d+$/',
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						pal: Number(action.options.palette),
					},
				})
			},
			learn: (action) => {
				const segment = instance.getSegment(action.options.selectedSegment)
				if (!segment) return undefined
				return { palette: segment.pal }
			},
		},
		loadPreset: {
			name: 'Load Preset',
			description: 'Load a previously saved preset',
			options: [
				{
					type: 'dropdown',
					label: 'Preset',
					id: 'targetPreset',
					default: 1,
					choices: instance.getPresetChoices(),
					// Allows presets that haven't been loaded yet to be entered by number
					allowCustom: true,
					regex: '/^\\d+$/',
				},
			],
			callback: async (action) => {
				const preset = numberOption(instance, action.options.targetPreset, 'preset')
				if (preset === undefined) return
				if (!Number.isInteger(preset) || preset < 1) {
					instance.log('warn', `Invalid preset "${action.options.targetPreset}", command not sent`)
					return
				}
				instance.presetRequested(preset)
				instance.send({ ps: preset })
			},
		},
		cyclePreset: {
			name: 'Next / Previous Preset',
			description:
				'Step through the saved presets in a range, wrapping around at the ends, or pick a random one from the range',
			options: [
				{
					type: 'dropdown',
					label: 'Direction',
					id: 'direction',
					default: 'next',
					choices: [
						{ id: 'next', label: 'Next' },
						{ id: 'previous', label: 'Previous' },
						{ id: 'random', label: 'Random' },
					],
				},
				{
					type: 'number',
					label: 'First preset',
					id: 'first',
					default: 1,
					min: 1,
					max: 250,
					clampValues: true,
					asInteger: true,
				},
				{
					type: 'number',
					label: 'Last preset',
					id: 'last',
					default: 10,
					min: 1,
					max: 250,
					clampValues: true,
					asInteger: true,
				},
			],
			callback: async (action) => {
				const first = numberOption(instance, action.options.first, 'first preset')
				const last = numberOption(instance, action.options.last, 'last preset')
				if (first === undefined || last === undefined) return
				if (first > last) {
					instance.log('warn', `First preset (${first}) must not be above last preset (${last}), command not sent`)
					return
				}
				const direction = action.options.direction
				// Step through the presets that are actually saved: WLED's own cycling counts through every slot
				// number, and does nothing on an empty one
				const saved = Object.keys(instance.presets)
					.map(Number)
					.filter((id) => id >= first && id <= last)
					.sort((a, b) => a - b)
				if (saved.length === 0) {
					// Preset names not loaded: fall back to WLED's "first~last~" (next), "first~last~-" (previous)
					// and "first~lastr" (random)
					const suffix = { next: '~', previous: '~-', random: 'r' }[direction] ?? '~'
					instance.send({ ps: first === last ? first : `${first}~${last}${suffix}` })
					return
				}
				// Step from the last requested preset, since WLED takes a moment to report it
				const current = instance.latest('preset', instance.activePreset)
				let target
				if (direction === 'random') {
					const others = saved.filter((id) => id !== current)
					const choices = others.length > 0 ? others : saved
					target = choices[Math.floor(Math.random() * choices.length)]
				} else if (direction === 'previous') {
					target = [...saved].reverse().find((id) => id < current) ?? saved[saved.length - 1]
				} else {
					target = saved.find((id) => id > current) ?? saved[0]
				}
				instance.presetRequested(target)
				instance.send({ ps: target })
			},
		},
		playlistControl: {
			name: 'Playlist Control',
			description: 'Skip to the next entry of the running playlist, or stop it. To start a playlist, load its preset.',
			options: [
				{
					type: 'dropdown',
					label: 'Command',
					id: 'command',
					default: 'next',
					choices: [
						{ id: 'next', label: 'Next entry' },
						{ id: 'stop', label: 'Stop' },
					],
				},
			],
			callback: async (action) => {
				if (action.options.command === 'stop') {
					// WLED unloads a running playlist when a segment's effect is set outside a preset; "~0" keeps the
					// current effect. The segment has to be given by id: WLED ignores this in the {"seg":{...}} form
					// WLED doesn't send the new state when a playlist stops, so ask for it with "v"
					instance.send({ seg: [{ id: instance.state?.mainseg ?? 0, fx: '~0' }], v: true })
				} else {
					instance.send({ np: true, v: true })
				}
			},
		},
		setTransition: {
			name: 'Set Transition Time',
			description: 'Set how long WLED takes to fade between changes',
			options: [
				{
					type: 'number',
					label: 'Transition time (seconds)',
					id: 'seconds',
					default: 0.7,
					min: 0,
					max: 65,
					step: 0.1,
					clampValues: true,
				},
				{
					type: 'checkbox',
					label: 'Only for the next change',
					id: 'once',
					default: false,
					disableAutoExpression: true,
					tooltip: 'Use this transition for the next change only, then return to the normal transition time',
				},
			],
			callback: async (action) => {
				const seconds = numberOption(instance, action.options.seconds, 'transition time')
				if (seconds === undefined) return
				// WLED counts transitions in tenths of a second
				const tenths = Math.round(seconds * 10)
				// WLED doesn't send the new state after a transition change, so ask for it with "v"
				instance.send(action.options.once ? { tt: tenths } : { transition: tenths, v: true })
			},
		},
		nightLight: {
			name: 'Night Light',
			description:
				'Turn the night light timer on or off. It fades or switches to the target brightness over the duration.',
			options: [
				{
					type: 'dropdown',
					label: 'State',
					id: 'selectedState',
					default: 0,
					disableAutoExpression: true,
					choices: [
						{ id: 0, label: 'Turn On' },
						{ id: 1, label: 'Turn Off' },
						{ id: 2, label: 'Toggle' },
					],
				},
				{
					type: 'number',
					label: 'Duration (minutes)',
					id: 'duration',
					default: 60,
					min: 1,
					max: 255,
					clampValues: true,
					asInteger: true,
				},
				{
					type: 'dropdown',
					label: 'Mode',
					id: 'mode',
					default: 1,
					choices: [
						{ id: 0, label: 'Instant (switch at the end)' },
						{ id: 1, label: 'Fade' },
						{ id: 2, label: 'Color fade' },
						{ id: 3, label: 'Sunrise' },
					],
				},
				{
					type: 'number',
					label: 'Target brightness',
					id: 'targetBrightness',
					default: 0,
					min: 0,
					max: 255,
					clampValues: true,
					asInteger: true,
				},
			],
			callback: async (action) => {
				const duration = numberOption(instance, action.options.duration, 'duration')
				const targetBrightness = numberOption(instance, action.options.targetBrightness, 'target brightness')
				if (duration === undefined || targetBrightness === undefined) return
				instance.send({
					nl: {
						on: targetPowerState(action.options.selectedState),
						dur: duration,
						mode: Number(action.options.mode),
						tbri: targetBrightness,
					},
				})
			},
		},
		setSegOption: {
			name: 'Segment Freeze / Reverse / Mirror',
			description: 'Turn a segment option on, off or toggle it',
			options: [
				instance.getSegmentOption(),
				{
					type: 'dropdown',
					label: 'Option',
					id: 'option',
					default: 'frz',
					choices: [
						{ id: 'frz', label: 'Freeze (pause the effect)' },
						{ id: 'rev', label: 'Reverse' },
						{ id: 'mi', label: 'Mirror' },
					],
				},
				{
					type: 'dropdown',
					label: 'State',
					id: 'selectedState',
					default: 2,
					disableAutoExpression: true,
					choices: [
						{ id: 0, label: 'Turn On' },
						{ id: 1, label: 'Turn Off' },
						{ id: 2, label: 'Toggle' },
					],
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						[action.options.option]: targetPowerState(action.options.selectedState),
					},
				})
			},
		},
		setSegCct: {
			name: 'Set Segment Color Temperature',
			description: 'Set the white color temperature of a segment, on strips with tunable white (CCT)',
			options: [
				instance.getSegmentOption(),
				{
					type: 'number',
					label: 'Color temperature (0 = warm, 255 = cold)',
					id: 'cct',
					default: 127,
					min: 0,
					max: 255,
					clampValues: true,
					asInteger: true,
				},
			],
			callback: async (action) => {
				if (!findSegment(action)) return
				const cct = numberOption(instance, action.options.cct, 'color temperature')
				if (cct === undefined) return
				instance.send({
					seg: {
						id: instance.getSegmentId(action.options.selectedSegment),
						cct,
					},
				})
			},
		},
		setSyncSend: {
			name: 'Sync: Send Changes',
			description: 'Turn on, off or toggle sending changes to other WLED devices in the same sync group',
			options: [
				{
					type: 'dropdown',
					label: 'State',
					id: 'selectedState',
					default: 2,
					disableAutoExpression: true,
					choices: [
						{ id: 0, label: 'Turn On' },
						{ id: 1, label: 'Turn Off' },
						{ id: 2, label: 'Toggle' },
					],
				},
			],
			callback: async (action) => {
				// WLED doesn't send the new state after a sync change, so ask for it with "v"
				instance.send({ udpn: { send: targetPowerState(action.options.selectedState) }, v: true })
			},
		},
		reboot: {
			name: 'Reboot WLED',
			description:
				'Restart the WLED controller. The lights go out briefly and the connection drops; it comes back by itself if Reconnect is on in the connection settings.',
			options: [],
			callback: async () => {
				instance.send({ rb: true })
			},
		},
	})
}

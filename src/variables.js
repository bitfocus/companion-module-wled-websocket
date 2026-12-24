export function setupVariables(instance) {
	let variables = [
		{ variableId: 'power', name: 'Global Power' },
		{ variableId: 'brightness', name: 'Global Brightness' },
		{ variableId: 'brightness_percent', name: 'Global Brightness (%)' },
		{ variableId: 'preset', name: 'Current Preset' },
		{ variableId: 'preset_name', name: 'Current Preset Name' },
		{ variableId: 'playlist', name: 'Current Playlist' },
		{ variableId: 'playlist_name', name: 'Current Playlist Name' },
		{ variableId: 'transition', name: 'Transition Time (seconds)' },
		{ variableId: 'nightlight', name: 'Night Light On' },
		{ variableId: 'nightlight_remaining', name: 'Night Light Time Remaining (seconds)' },
		{ variableId: 'sync_send', name: 'Sync Sending' },
		{ variableId: 'sync_receive', name: 'Sync Receiving' },
		{ variableId: 'version', name: 'WLED Version' },
		{ variableId: 'processor', name: 'WLED Processor' },
		{ variableId: 'led_count', name: 'LED Count' },
		{ variableId: 'current', name: 'Current (mA)' },
		{ variableId: 'max_current', name: 'Max Current (mA)' },
		{ variableId: 'name', name: 'WLED Name' },
		{ variableId: 'free_heap', name: 'Free Heap' },
		{ variableId: 'uptime', name: 'Uptime' },
		{ variableId: 'ip_address', name: 'IP Address' },
	]

	for (const [id, name] of Object.entries(instance.presets)) {
		variables.push({ variableId: `preset_${id}_name`, name: `Preset ${id} Name (${name})` })
	}

	for (let i = 0; i < instance.segmentCount; i++) {
		variables.push(
			{ variableId: `segment_${i + 1}_name`, name: `Segment ${i + 1} Name` },
			{ variableId: `segment_${i + 1}_power`, name: `Segment ${i + 1} Power` },
			{ variableId: `segment_${i + 1}_brightness`, name: `Segment ${i + 1} Brightness` },
			{ variableId: `segment_${i + 1}_brightness_percent`, name: `Segment ${i + 1} Brightness (%)` },
			{ variableId: `segment_${i + 1}_color`, name: `Segment ${i + 1} Color` },
			{ variableId: `segment_${i + 1}_cct`, name: `Segment ${i + 1} Color Temperature` },
			{ variableId: `segment_${i + 1}_freeze`, name: `Segment ${i + 1} Freeze` },
			{ variableId: `segment_${i + 1}_reverse`, name: `Segment ${i + 1} Reverse` },
			{ variableId: `segment_${i + 1}_mirror`, name: `Segment ${i + 1} Mirror` },
			{ variableId: `segment_${i + 1}_effect`, name: `Segment ${i + 1} Effect` },
			{ variableId: `segment_${i + 1}_effect_name`, name: `Segment ${i + 1} Effect Name` },
			{ variableId: `segment_${i + 1}_palette`, name: `Segment ${i + 1} Palette` },
			{ variableId: `segment_${i + 1}_palette_name`, name: `Segment ${i + 1} Palette Name` },
			{ variableId: `segment_${i + 1}_effect_speed`, name: `Segment ${i + 1} Effect Speed` },
			{ variableId: `segment_${i + 1}_effect_intensity`, name: `Segment ${i + 1} Effect Intensity` },
			{ variableId: `segment_${i + 1}_effect_custom_1`, name: `Segment ${i + 1} Effect Custom Slider 1` },
			{ variableId: `segment_${i + 1}_effect_custom_2`, name: `Segment ${i + 1} Effect Custom Slider 2` },
			{ variableId: `segment_${i + 1}_effect_custom_3`, name: `Segment ${i + 1} Effect Custom Slider 3` },
			{ variableId: `segment_${i + 1}_speed_label`, name: `Segment ${i + 1} Speed Label` },
			{ variableId: `segment_${i + 1}_intensity_label`, name: `Segment ${i + 1} Intensity Label` },
			{ variableId: `segment_${i + 1}_custom_1_label`, name: `Segment ${i + 1} Custom Slider 1 Label` },
			{ variableId: `segment_${i + 1}_custom_2_label`, name: `Segment ${i + 1} Custom Slider 2 Label` },
			{ variableId: `segment_${i + 1}_custom_3_label`, name: `Segment ${i + 1} Custom Slider 3 Label` },
		)
	}
	instance.setVariableDefinitions(Object.fromEntries(variables.map(({ variableId, name }) => [variableId, { name }])))
}

// WLED reports segment colors as `col`: [primary, secondary, tertiary], each [r, g, b] or [r, g, b, w].
// Returns the primary color as "#RRGGBB".
function primaryColorHex(col) {
	const primary = col?.[0]
	if (typeof primary === 'string') return '#' + primary.slice(0, 6).toUpperCase()
	if (!Array.isArray(primary) || primary.length < 3) return undefined
	return (
		'#' +
		primary
			.slice(0, 3)
			.map((c) => Number(c).toString(16).padStart(2, '0'))
			.join('')
			.toUpperCase()
	)
}

// Converts a 0-255 brightness to a whole percentage. Only 0 is 0%, so lights that are on never show as 0%.
function brightnessPercent(bri) {
	if (typeof bri !== 'number') return 'unknown'
	return bri > 0 ? Math.max(1, Math.round((bri / 255) * 100)) : 0
}

export function parseWLEDVariables(instance, data) {
	let variables = {}
	if (data.state != null) {
		variables['power'] = data.state.on ?? 'unknown'
		variables['brightness'] = data.state.bri ?? 'unknown'
		variables['brightness_percent'] = brightnessPercent(data.state.bri)
		variables['preset'] = data.state.ps == -1 ? 'none' : (data.state.ps ?? 'unknown')
		variables['preset_name'] = data.state.ps == -1 ? 'none' : (instance.presets[data.state.ps] ?? 'unknown')
		for (const [id, name] of Object.entries(instance.presets)) {
			variables[`preset_${id}_name`] = name
		}
		const playlist = data.state.pl
		variables['playlist'] = playlist === undefined ? 'unknown' : playlist < 0 ? 'none' : playlist
		variables['playlist_name'] =
			playlist === undefined ? 'unknown' : playlist < 0 ? 'none' : (instance.presets[playlist] ?? 'unknown')
		// WLED reports the transition time in tenths of a second
		variables['transition'] = data.state.transition === undefined ? 'unknown' : data.state.transition / 10
		variables['nightlight'] = data.state.nl?.on ?? 'unknown'
		variables['sync_send'] = data.state.udpn?.send ?? 'unknown'
		variables['sync_receive'] = data.state.udpn?.recv ?? 'unknown'
		variables['nightlight_remaining'] = data.state.nl?.on ? Math.max(0, data.state.nl.rem ?? 0) : 0
		if (data.state.seg != null) {
			for (let i = 0; i < instance.segmentCount; i++) {
				variables[`segment_${i + 1}_name`] = data.state.seg[i]?.n ?? `Segment ${i + 1}`
				variables[`segment_${i + 1}_power`] = data.state.seg[i]?.on ?? 'unknown'
				variables[`segment_${i + 1}_brightness`] = data.state.seg[i]?.bri ?? 'unknown'
				variables[`segment_${i + 1}_brightness_percent`] = brightnessPercent(data.state.seg[i]?.bri)
				variables[`segment_${i + 1}_color`] = primaryColorHex(data.state.seg[i]?.col) ?? 'unknown'
				variables[`segment_${i + 1}_cct`] = data.state.seg[i]?.cct ?? 'unknown'
				variables[`segment_${i + 1}_freeze`] = data.state.seg[i]?.frz ?? 'unknown'
				variables[`segment_${i + 1}_reverse`] = data.state.seg[i]?.rev ?? 'unknown'
				variables[`segment_${i + 1}_mirror`] = data.state.seg[i]?.mi ?? 'unknown'
				variables[`segment_${i + 1}_effect`] = data.state.seg[i]?.fx ?? 'unknown'
				variables[`segment_${i + 1}_effect_name`] = instance.effects[data.state.seg[i]?.fx] ?? 'unknown'
				variables[`segment_${i + 1}_palette`] = data.state.seg[i]?.pal ?? 'unknown'
				variables[`segment_${i + 1}_palette_name`] = instance.palettes[data.state.seg[i]?.pal] ?? 'unknown'
				variables[`segment_${i + 1}_effect_speed`] = data.state.seg[i]?.sx ?? 'unknown'
				variables[`segment_${i + 1}_effect_intensity`] = data.state.seg[i]?.ix ?? 'unknown'
				variables[`segment_${i + 1}_effect_custom_1`] = data.state.seg[i]?.c1 ?? 'unknown'
				variables[`segment_${i + 1}_effect_custom_2`] = data.state.seg[i]?.c2 ?? 'unknown'
				variables[`segment_${i + 1}_effect_custom_3`] = data.state.seg[i]?.c3 ?? 'unknown'
				// What the current effect calls each slider; empty when the effect doesn't use it
				const sliders = instance.effectSliders[data.state.seg[i]?.fx]
				variables[`segment_${i + 1}_speed_label`] = sliders?.sx ?? 'unknown'
				variables[`segment_${i + 1}_intensity_label`] = sliders?.ix ?? 'unknown'
				variables[`segment_${i + 1}_custom_1_label`] = sliders?.c1 ?? 'unknown'
				variables[`segment_${i + 1}_custom_2_label`] = sliders?.c2 ?? 'unknown'
				variables[`segment_${i + 1}_custom_3_label`] = sliders?.c3 ?? 'unknown'
			}
		}
	}
	if (data.info != null) {
		variables['version'] = data.info.ver ?? 'unknown'
		variables['processor'] = data.info.arch ?? 'unknown'
		variables['led_count'] = data.info.leds?.count ?? 'unknown'
		variables['current'] = data.info.leds?.pwr ?? 'unknown'
		variables['max_current'] = data.info.leds?.maxpwr ?? 'unknown'
		variables['name'] = data.info.name ?? 'unknown'
		variables['free_heap'] = data.info.freeheap ?? 'unknown'
		variables['uptime'] = data.info.uptime ?? 'unknown'
		variables['ip_address'] = data.info.ip ?? 'unknown'
	}

	// Only send values that differ from what Companion already has
	let changedVariables = {}
	for (const [variableId, value] of Object.entries(variables)) {
		if (instance.getVariableValue(variableId) !== value) {
			changedVariables[variableId] = value
		}
	}
	if (Object.keys(changedVariables).length > 0) {
		instance.setVariableValues(changedVariables)
	}
}

import { InstanceBase, InstanceStatus } from '@companion-module/base'
import WebSocket from 'ws'
import { upgradeScripts } from './upgrades.js'
import { setupActions } from './actions.js'
import { setupFeedbacks } from './feedbacks.js'
import { setupVariables, parseWLEDVariables } from './variables.js'
import { setupPresets } from './presets.js'

// How often to ping WLED, and how many pings in a row may go unanswered before the connection
// is considered dead. Allowing a few misses keeps a brief Wi-Fi hiccup from dropping the connection.
const HEARTBEAT_INTERVAL = 5000
const HEARTBEAT_MAX_MISSED = 3
// Timeout for the HTTP requests that load effect, palette and preset names
const HTTP_TIMEOUT = 5000
// Give up on a connection attempt that gets no answer after this long, so a new one is made
const CONNECT_TIMEOUT = 10000
// How long to go by what was last sent, while WLED hasn't reported the result yet. WLED sends state
// updates at most once per second.
const EXPECTED_FOR = 2000

export const UpgradeScripts = upgradeScripts

// The effect parameters in the order WLED's effect metadata lists their slider labels
const SLIDERS = [
	{ id: 'sx', name: 'Speed' },
	{ id: 'ix', name: 'Intensity' },
	{ id: 'c1', name: 'Custom 1' },
	{ id: 'c2', name: 'Custom 2' },
	{ id: 'c3', name: 'Custom 3' },
]

// Reads the slider labels from an effect's /json/fxdata entry, e.g. "!,Duty cycle;!,!;!;01".
// The first ";" section lists the labels: "!" means the default name, and an empty or missing
// label means the effect doesn't use that slider. An effect with no data at all (other than Solid,
// effect 0) uses Speed and Intensity, as in WLED's own UI. Returns { sx: 'Speed', ix: 'Duty cycle', … }.
function parseEffectSliders(fxdata, effectId) {
	if (!fxdata && effectId > 0) fxdata = '!,!'
	const labels = String(fxdata ?? '')
		.split(';')[0]
		.split(',')
	const sliders = {}
	SLIDERS.forEach((slider, i) => {
		const label = labels[i]?.trim()
		sliders[slider.id] = !label ? '' : label === '!' ? slider.name : label
	})
	return sliders
}

export default class WLEDInstance extends InstanceBase {
	static TIMING = { connect: CONNECT_TIMEOUT, heartbeat: HEARTBEAT_INTERVAL }

	isInitialized = false

	async init(config) {
		this.config = config

		this.segmentCount = 0
		this.segments = []
		this.isOn = false
		this.lor = 0
		this.brightness = 0
		this.state = null
		// Names loaded over HTTP, since the WebSocket API doesn't send them
		this.effects = []
		this.effectSliders = []
		this.palettes = []
		this.presets = {}
		this.playlists = new Set()
		this.presetsModified = undefined
		// True once WLED reports a version that can step the brightness within limits
		this.supportsStepLimits = false
		this.expected = new Map()
		this.lastPreset = undefined
		this.presetBefore = undefined
		this.commandSentAt = 0

		this.initActions()
		this.initFeedbacks()
		this.initVariables()
		this.initPresets()

		this.isInitialized = true
		this.initWebSocket()
	}

	async destroy() {
		this.isInitialized = false
		if (this.reconnect_timer) {
			clearTimeout(this.reconnect_timer)
			this.reconnect_timer = null
		}
		this.closeWebSocket()
	}

	async configUpdated(config) {
		this.config = config
		// The device may have changed, so reload the preset names on the next info message
		this.presetsModified = undefined
		// The ready-made buttons' text uses the connection label, which may have changed
		this.initPresets()
		this.initWebSocket()
	}

	maybeReconnect() {
		if (this.isInitialized && this.config.reconnect) {
			if (this.reconnect_timer) {
				clearTimeout(this.reconnect_timer)
			}
			this.reconnect_timer = setTimeout(() => {
				this.initWebSocket()
			}, 5000)
		}
	}

	// Stops the timers and closes the current socket without letting its events affect the instance
	closeWebSocket() {
		if (this.polling_timer) {
			clearInterval(this.polling_timer)
			this.polling_timer = null
		}
		if (this.heartbeat_timer) {
			clearInterval(this.heartbeat_timer)
			this.heartbeat_timer = null
		}
		if (this.ws) {
			this.ws.removeAllListeners()
			// Keep a no-op error listener so a late socket error can't crash the process
			this.ws.on('error', () => {})
			this.ws.terminate()
			delete this.ws
		}
	}

	initWebSocket() {
		if (this.reconnect_timer) {
			clearTimeout(this.reconnect_timer)
			this.reconnect_timer = null
		}
		this.closeWebSocket()

		if (!this.getHost()) {
			this.updateStatus(InstanceStatus.BadConfig, `IP address is missing`)
			return
		}

		this.updateStatus(InstanceStatus.Connecting)

		let ws
		try {
			ws = new WebSocket('ws://' + this.getHost() + '/ws', { handshakeTimeout: WLEDInstance.TIMING.connect })
		} catch (e) {
			this.updateStatus(InstanceStatus.BadConfig, `Invalid IP address: ${e.message}`)
			return
		}
		this.ws = ws

		ws.on('open', () => {
			this.updateStatus(InstanceStatus.Ok)
			this.lastError = null
			// Reload the preset names after a reconnect too, in case the last load failed
			this.presetsModified = undefined
			this.loadEffectsAndPalettes()

			ws.missedPongs = 0
			this.heartbeat_timer = setInterval(() => {
				if (ws.missedPongs >= HEARTBEAT_MAX_MISSED) {
					this.log('warn', 'No response from WLED, closing connection')
					ws.terminate()
					return
				}
				ws.missedPongs++
				ws.ping()
			}, WLEDInstance.TIMING.heartbeat)

			if (this.config.polling && this.config.interval > 0) {
				this.polling_timer = setInterval(() => {
					this.send({ v: true })
				}, this.config.interval)
			}
		})
		ws.on('pong', () => {
			ws.missedPongs = 0
		})
		ws.on('close', (code) => {
			this.closeWebSocket()
			this.updateStatus(InstanceStatus.Disconnected, `Connection closed with code ${code}`)
			this.maybeReconnect()
		})

		ws.on('message', this.messageReceivedFromWebSocket.bind(this))

		ws.on('error', (data) => {
			// While the device is offline every reconnect attempt fails the same way, so only log a
			// repeated error at debug level
			const message = `WebSocket error: ${data}`
			this.log(message === this.lastError ? 'debug' : 'error', message)
			this.lastError = message
		})
	}

	// The host (and optional port) of the WLED device: the discovered device if one is selected
	// (given as "ip:port"), otherwise the manually entered address without stray spaces or a
	// pasted http:// or ws:// prefix
	getHost() {
		if (this.config.bonjourHost) return this.config.bonjourHost
		return String(this.config.targetIp ?? '')
			.trim()
			.replace(/^(https?|wss?):\/\//i, '')
			.replace(/\/+$/, '')
	}

	// Remember a value that was just sent, so the next press doesn't work from an outdated one
	expect(key, value) {
		this.expected.set(key, { value, until: Date.now() + EXPECTED_FOR })
	}

	// The value last sent, if that was a moment ago, otherwise the one WLED reported
	latest(key, reported) {
		const expected = this.expected.get(key)
		return expected && Date.now() < expected.until ? expected.value : reported
	}

	// Go by what WLED reports again, because a command wasn't carried out
	forgetExpected() {
		if (this.latest('preset') !== undefined) this.lastPreset = this.presetBefore
		this.expected.clear()
	}

	get latestIsOn() {
		return this.latest('on', this.latest('preset on', this.isOn))
	}

	loadPreset(preset) {
		// WLED ignores a request for the preset it is already showing, even when a playlist chose it.
		// Stopping the playlist leaves the lights on that preset.
		const { ps, pl } = this.state ?? {}
		const stopPlaylist = pl > 0 && preset === ps && this.latest('preset', pl) === pl
		if (this.latest('preset') === undefined) this.presetBefore = this.lastPreset
		// Loading a preset can change everything else, and turn the lights on. Loading the one WLED
		// last reported keeps them as they were, because that preset may be one that turns them off.
		this.expected.clear()
		this.expect('preset', preset)
		this.expect('preset on', preset === ps ? this.isOn : true)
		this.lastPreset = preset
		if (stopPlaylist) this.stopPlaylist()
		else this.send({ ps: preset })
	}

	stopPlaylist() {
		// WLED unloads a running playlist when a segment's effect is set outside a preset; "~0" keeps the
		// current effect. The segment has to be given by id: WLED ignores this in the {"seg":{...}} form
		// WLED doesn't send the new state when a playlist stops, so ask for it with "v"
		this.send({ seg: [{ id: this.state?.mainseg ?? 0, fx: '~0' }], v: true })
	}

	send(payload) {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			this.forgetExpected()
			this.log('warn', 'Not connected to WLED, command not sent')
			return
		}
		this.ws.send(JSON.stringify(payload))
		// Polling only asks for the state, with nothing but "v"
		if (Object.keys(payload).some((key) => key !== 'v')) this.commandSentAt = Date.now()
	}

	async fetchJson(path) {
		const response = await fetch(`http://${this.getHost()}${path}`, { signal: AbortSignal.timeout(HTTP_TIMEOUT) })
		if (!response.ok) throw new Error(`HTTP ${response.status}`)
		return response.json()
	}

	async loadEffectsAndPalettes() {
		// Load each list on its own, so one failed request (fxdata is the largest) doesn't lose the others
		const [effects, palettes, fxdata] = await Promise.allSettled([
			this.fetchJson('/json/eff'),
			this.fetchJson('/json/pal'),
			this.fetchJson('/json/fxdata'),
		])
		if (!this.isInitialized) return
		for (const [name, result] of [
			['effect names', effects],
			['palette names', palettes],
			['effect slider labels', fxdata],
		]) {
			if (result.status === 'rejected') this.log('warn', `Could not load ${name}: ${result.reason?.message}`)
		}
		if (effects.status === 'fulfilled' && Array.isArray(effects.value)) this.effects = effects.value
		if (palettes.status === 'fulfilled' && Array.isArray(palettes.value)) this.palettes = palettes.value
		if (fxdata.status === 'fulfilled' && Array.isArray(fxdata.value)) {
			this.effectSliders = fxdata.value.map((entry, id) => parseEffectSliders(entry, id))
		}
		if (![effects, palettes, fxdata].some((result) => result.status === 'fulfilled')) return
		try {
			this.namesUpdated()
		} catch (e) {
			this.log('warn', `Could not update effect and palette names: ${e.message}`)
		}
	}

	async loadPresets() {
		try {
			const presets = await this.fetchJson('/presets.json')
			if (!this.isInitialized) return
			this.presets = {}
			this.playlists = new Set()
			for (const [id, preset] of Object.entries(presets ?? {})) {
				// Preset 0 is an internal placeholder, and unnamed slots are empty
				if (Number(id) > 0 && preset?.n) {
					this.presets[id] = preset.n
					// A preset with a playlist starts that playlist when it is loaded
					if (preset.playlist) this.playlists.add(Number(id))
				}
			}
			this.namesUpdated()
		} catch (e) {
			this.log('warn', `Could not load preset names: ${e.message}`)
		}
	}

	// Refresh everything that shows effect, palette or preset names
	namesUpdated() {
		this.initActions()
		this.initFeedbacks()
		// Preset names are variables, and the ready-made buttons include one per preset
		this.initVariables()
		this.initPresets()
		if (this.state) {
			parseWLEDVariables(this, { state: this.state })
		}
		this.checkAllFeedbacks()
	}

	parseWLEDState(data) {
		this.state = data
		this.isOn = data.on
		this.lor = data.lor
		this.brightness = data.bri
		// While a playlist runs, WLED reports its current entry in "ps" and the playlist's own number in
		// "pl". After a manual change "ps" is -1, so remember the last one to step from.
		const active = data.pl > 0 ? data.pl : data.ps
		if (active > 0) this.lastPreset = this.presetBefore = active
		if (active === this.expected.get('preset')?.value) {
			this.expected.delete('preset')
			this.expected.delete('preset on')
		}
		const segments = Array.isArray(data.seg) ? data.seg : []
		// Segment names appear in the Segment dropdowns, so rebuild them when a name changes too
		const segmentNames = segments.map((segment) => segment.n ?? '').join('\n')
		if (this.segmentCount != segments.length || this.segmentNames !== segmentNames) {
			this.segmentCount = segments.length
			this.segmentNames = segmentNames
			this.segments = segments
			this.initActions()
			this.initFeedbacks()
			this.initVariables()
			this.initPresets()
		}
		this.segments = segments
		this.checkAllFeedbacks()
	}

	parseWLEDInfo(data) {
		const [major, minor, patch] = String(data.ver ?? '')
			.split(/[^0-9]+/)
			.map(Number)
		// WLED went from 0.15 to 16. Forks numbered in between are based on older versions.
		this.supportsStepLimits = major >= 16 || (major === 0 && (minor > 15 || (minor === 15 && patch >= 1)))
		// fs.pmt is the time the presets were last modified, so reload the names when it changes
		const presetsModified = data.fs?.pmt
		if (presetsModified !== this.presetsModified) {
			this.presetsModified = presetsModified
			this.loadPresets()
		}
	}

	messageReceivedFromWebSocket(data) {
		let msgValue = null
		try {
			msgValue = JSON.parse(data)
		} catch (e) {
			return
		}
		if (msgValue === null || typeof msgValue !== 'object') return
		if (msgValue.error !== undefined && msgValue.state == null) {
			// WLED drops a command that arrives while it is busy, for example answering an HTTP request.
			// It isn't sent again, because WLED gives the same answer when only its reply failed.
			this.forgetExpected()
			const reason = msgValue.error === 3 ? 'WLED was busy' : `WLED reported error ${msgValue.error}`
			if (Date.now() - this.commandSentAt < EXPECTED_FOR) {
				this.log('warn', `${reason}, so a command may not have been carried out`)
			} else {
				this.log('debug', `${reason}, so a state update may be missing`)
			}
		}
		if (msgValue.state != null) {
			this.parseWLEDState(msgValue.state)
		}
		if (msgValue.info != null) {
			this.parseWLEDInfo(msgValue.info)
		}
		parseWLEDVariables(this, msgValue)
	}

	// Returns the segment at the given index, or undefined if it doesn't exist (e.g. it was deleted on the device)
	getSegment(index) {
		const i = Number(index)
		return Number.isInteger(i) && i >= 0 && i < this.segments.length ? this.segments[i] : undefined
	}

	// The id to send to WLED for the segment at the given index. WLED leaves deleted segments out of
	// its list until it reboots, so a segment's position in the list can differ from its id.
	getSegmentId(index) {
		return this.getSegment(index)?.id ?? Number(index)
	}

	getSegmentChoices() {
		var dropdownChoices = []
		for (let i = 0; i < this.segmentCount; i++) {
			const name = this.segments[i]?.n
			const choice = {
				id: i,
				label: name ? `Segment ${i + 1}: ${name}` : `Segment ${i + 1}`,
			}
			dropdownChoices.push(choice)
		}
		return dropdownChoices
	}

	// The Segment option shared by every segment action and feedback
	getSegmentOption() {
		return {
			type: 'dropdown',
			label: 'Segment',
			id: 'selectedSegment',
			default: 0,
			choices: this.getSegmentChoices(),
			expressionDescription: 'The segment number counting from 0, so Segment 1 is 0',
		}
	}

	// Effects sorted by name, without WLED's reserved placeholder slots
	getEffectChoices() {
		return this.effects
			.map((name, id) => ({ id, label: name }))
			.filter((choice) => choice.label && choice.label !== 'RSVD')
			.sort((a, b) => a.label.localeCompare(b.label))
	}

	getPaletteChoices() {
		return this.palettes.map((name, id) => ({ id, label: name }))
	}

	getPresetChoices() {
		return Object.entries(this.presets)
			.map(([id, name]) => ({
				id: Number(id),
				label: this.playlists.has(Number(id)) ? `${id}: ${name} (playlist)` : `${id}: ${name}`,
			}))
			.sort((a, b) => a.id - b.id)
	}

	getPlaylistChoices() {
		return this.getPresetChoices().filter((choice) => this.playlists.has(choice.id))
	}

	getConfigFields() {
		return [
			{
				type: 'bonjour-device',
				id: 'bonjourHost',
				label: 'WLED device',
				width: 6,
			},
			{
				type: 'textinput',
				id: 'targetIp',
				label: 'WLED IP address',
				width: 6,
				isVisibleExpression: '!$(options:bonjourHost)',
			},
			{
				type: 'checkbox',
				id: 'reconnect',
				label: 'Reconnect',
				tooltip: 'Reconnect on WebSocket error (after 5 secs)',
				width: 6,
				default: true,
			},
			{
				type: 'checkbox',
				id: 'polling',
				label: 'Poll for updates',
				width: 6,
				default: false,
			},
			{
				type: 'number',
				id: 'interval',
				label: 'Polling interval (ms)',
				width: 6,
				default: 1000,
				min: 100,
				max: 60000,
				isVisibleExpression: '$(options:polling)',
			},
		]
	}

	initFeedbacks() {
		setupFeedbacks(this)
	}

	initActions() {
		setupActions(this)
	}

	initVariables() {
		setupVariables(this)
	}

	initPresets() {
		setupPresets(this)
	}
}

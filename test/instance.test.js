import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocketServer } from 'ws'
import {
	Module as WLEDInstance,
	assertDefinitionsAreValid,
	startModule,
	upgradeScripts as UpgradeScripts,
} from './companion-host.mjs'
import { badNetwork } from './bad-network.mjs'

const cleanups = []
afterEach(async () => {
	while (cleanups.length) await cleanups.pop()()
})

async function waitFor(check, message) {
	for (let i = 0; i < 300; i++) {
		if (check()) return
		await sleep(10)
	}
	assert.fail(`Timed out waiting for ${message}`)
}

// A fake WLED serving the HTTP name lists and the /ws socket
async function fakeWled() {
	const wled = { received: [], sockets: [] }
	wled.message = {
		state: {
			on: true,
			bri: 128,
			ps: 1,
			pl: -1,
			lor: 0,
			transition: 7,
			seg: [
				{ id: 0, on: true, bri: 255, fx: 0, pal: 0, col: [[255, 0, 0]] },
				{ id: 2, on: true, bri: 1, fx: 1, pal: 0, col: [[0, 0, 255]] },
			],
		},
		info: { ver: '16.0.1', fs: { pmt: 1 } },
	}
	const files = {
		'/json/eff': ['Solid', 'Blink'],
		'/json/pal': ['Default'],
		'/json/fxdata': ['', '!,Duty cycle'],
		'/presets.json': { 0: {}, 1: { n: 'Warm' }, 4: { n: 'Party' } },
	}
	const server = http.createServer((request, response) => {
		response.statusCode = files[request.url] ? 200 : 404
		response.end(JSON.stringify(files[request.url] ?? {}))
	})
	const wss = new WebSocketServer({ server, path: '/ws' })
	wss.on('connection', (socket) => {
		wled.sockets.push(socket)
		socket.on('message', (data) => wled.received.push(JSON.parse(data)))
		socket.send(JSON.stringify(wled.message))
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	wled.host = `127.0.0.1:${server.address().port}`
	cleanups.push(() => {
		wled.sockets.forEach((socket) => socket.terminate())
		wss.close()
		server.closeAllConnections()
		server.close()
	})
	return wled
}

// Construct the instance the way Companion's host does, recording what it reports
async function connect(wled) {
	const t = { statuses: [], variables: {}, logs: [] }
	t.instance = new WLEDInstance({
		_isInstanceContext: true,
		id: 'test',
		label: 'wled',
		updateStatus: (status) => t.statuses.push(status),
		setActionDefinitions: (definitions) => (t.actions = definitions),
		setFeedbackDefinitions: (definitions) => (t.feedbacks = definitions),
		setVariableDefinitions: (definitions) => (t.variableDefinitions = definitions),
		setVariableValues: (values) => Object.assign(t.variables, values),
		getVariableValue: (id) => t.variables[id],
		setPresetDefinitions: (structure, presets) => Object.assign(t, { structure, presets }),
		checkAllFeedbacks: () => {},
		checkFeedbacks: () => {},
	})
	t.instance.log = (level, message) => t.logs.push({ level, message })
	cleanups.push(() => t.instance.destroy())
	await t.instance.init({ targetIp: wled.host, reconnect: false, polling: false, interval: 1000 })
	await waitFor(() => t.variables.preset_name === 'Warm' && t.instance.effects.length > 0, 'the first state and names')
	// Run an action and return what the WLED received
	t.run = async (actionId, options) => {
		const count = wled.received.length
		await t.actions[actionId].callback({ actionId, options })
		await waitFor(() => wled.received.length > count, 'the command')
		return wled.received.at(-1)
	}
	return t
}

const defaults = { mode: 'set', unit: 'percent', targetPercent: 50, targetBrightness: 127, allowOff: false }

test('connects and loads the state and names', async () => {
	const t = await connect(await fakeWled())
	assert.equal(t.statuses.at(-1), 'ok')
	assert.equal(t.variables.segment_2_effect_name, 'Blink')
	assert.deepEqual(t.instance.getPresetChoices(), [
		{ id: 1, label: '1: Warm' },
		{ id: 4, label: '4: Party' },
	])
})

test('brightness is reported as a percentage too', async () => {
	const t = await connect(await fakeWled())
	assert.equal(t.variables.brightness, 128)
	assert.equal(t.variables.brightness_percent, 50)
	assert.equal(t.variables.segment_1_brightness_percent, 100)
	// The lowest brightness is still on, so it must not read as 0%
	assert.equal(t.variables.segment_2_brightness_percent, 1)
	for (const id of ['brightness_percent', 'segment_1_brightness_percent', 'segment_2_brightness_percent']) {
		assert.ok(t.variableDefinitions[id], id)
	}
})

test('every whole percentage reads back as the same percentage', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	for (let targetPercent = 0; targetPercent <= 100; targetPercent++) {
		await t.actions.setBrightness.callback({ options: { ...defaults, targetPercent } })
	}
	await waitFor(() => wled.received.length === 101, 'all commands')
	assert.equal(wled.received[0].bri, 0)
	assert.equal(wled.received[1].bri, 3)
	assert.equal(wled.received[100].bri, 255)
	wled.received.forEach(({ bri }, percent) => {
		t.instance.messageReceivedFromWebSocket(JSON.stringify({ state: { ...wled.message.state, bri } }))
		assert.equal(t.variables.brightness_percent, percent)
	})
	assert.deepEqual(await t.run('setBrightness', { ...defaults, targetPercent: 0.1 }), { bri: 1 })
})

test('brightness can be changed by a percentage', async () => {
	const t = await connect(await fakeWled())
	const step = { ...defaults, targetPercent: 5 }
	assert.deepEqual(await t.run('setBrightness', { ...step, mode: 'inc' }), { bri: '~13' })
	assert.deepEqual(await t.run('setBrightness', { ...step, mode: 'dec' }), { bri: '1~255~-13' })
	assert.deepEqual(await t.run('setBrightness', { ...step, mode: 'dec', allowOff: true }), { bri: '~-13' })
})

test('brightness can still use the 0-255 range', async () => {
	const t = await connect(await fakeWled())
	const raw = { ...defaults, unit: 'raw', targetBrightness: 10 }
	assert.deepEqual(await t.run('setBrightness', raw), { bri: 10 })
	assert.deepEqual(await t.run('setBrightness', { ...raw, mode: 'dec' }), { bri: '1~255~-10' })
})

test('segment brightness goes to the segment id, not its position', async () => {
	const t = await connect(await fakeWled())
	const options = { ...defaults, selectedSegment: 1 }
	assert.deepEqual(await t.run('setSegBrightness', options), { seg: { id: 2, bri: 128 } })
})

test('an invalid percentage or a step of 0 sends nothing', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	await t.actions.setBrightness.callback({ options: { ...defaults, targetPercent: 'abc' } })
	await t.actions.setBrightness.callback({ options: { ...defaults, targetPercent: 0, mode: 'inc' } })
	await sleep(50)
	assert.deepEqual(wled.received, [])
	assert.match(t.logs.at(-1).message, /Invalid brightness "abc"/)
})

// Run every upgrade script in order, as Companion does for a connection from an old version
function upgrade(actions) {
	for (const script of UpgradeScripts) script({}, { config: null, actions, feedbacks: [] })
	return actions
}
const value = (v) => ({ isExpression: false, value: v })
const plain = (options) => Object.fromEntries(Object.entries(options).map(([id, option]) => [id, option.value]))

test('saved brightness actions keep their 0-255 value', async () => {
	const t = await connect(await fakeWled())
	const actions = upgrade([
		{ actionId: 'setBrightness', options: { targetBrightness: value(200) } },
		{ actionId: 'setSegBrightness', options: { selectedSegment: value(0), targetBrightness: value(80) } },
		{ actionId: 'setBrightness', options: { mode: value('dec'), targetBrightness: value(9), allowOff: value(true) } },
	])
	assert.deepEqual(await t.run('setBrightness', plain(actions[0].options)), { bri: 200 })
	assert.deepEqual(await t.run('setSegBrightness', plain(actions[1].options)), { seg: { id: 0, bri: 80 } })
	assert.deepEqual(await t.run('setBrightness', plain(actions[2].options)), { bri: '~-9' })
})

test('upgrading leaves percentage and expression values alone', () => {
	const percent = Object.fromEntries(Object.entries(defaults).map(([id, v]) => [id, value(v)]))
	assert.deepEqual(upgrade([{ actionId: 'setBrightness', options: { ...percent } }])[0].options, percent)
	const expression = { isExpression: true, value: '$(internal:custom_level)' }
	const [action] = upgrade([{ actionId: 'setBrightness', options: { targetBrightness: expression } }])
	assert.deepEqual(action.options.targetBrightness, expression)
	assert.equal(action.options.unit.value, 'raw')
})

// Send the module a changed state, as WLED does
function report(t, wled, state, info) {
	Object.assign(wled.message.state, state)
	Object.assign(wled.message.info, info)
	t.instance.messageReceivedFromWebSocket(JSON.stringify(wled.message))
}

test('WLED versions without step limits get the resulting brightness', async () => {
	const dim = { ...defaults, mode: 'dec', unit: 'raw', targetBrightness: 50 }
	for (const [ver, limits] of [
		['0.14.4', false],
		['0.15.0', false],
		['0.15.0-b7', false],
		['14.7.0', false],
		['0.15.1', true],
		['0.16.0-alpha', true],
		['16.0.1', true],
		[undefined, false],
	]) {
		const wled = await fakeWled()
		wled.message.info.ver = ver
		const t = await connect(wled)
		assert.equal(t.instance.supportsStepLimits, limits, `version ${ver}`)
		if (limits) continue
		// Quick presses continue from the last one, before WLED reports the new brightness
		for (const bri of [78, 28, 1, 1]) assert.deepEqual(await t.run('setBrightness', dim), { bri })
		assert.deepEqual(await t.run('setBrightness', { ...dim, mode: 'inc' }), { bri: '~50' })
		assert.deepEqual(await t.run('setBrightness', dim), { bri: 1 })
		assert.deepEqual(await t.run('setSegBrightness', { ...dim, selectedSegment: 0 }), { seg: { id: 0, bri: 205 } })
	}
})

test('quick brightness changes start from the right level on older WLED versions', async () => {
	const wled = await fakeWled()
	wled.message.info.ver = '0.15.0'
	Object.assign(wled.message.state.seg[0], { on: false, bri: 128 })
	const t = await connect(wled)
	const step = { ...defaults, unit: 'raw', targetBrightness: 13, selectedSegment: 0 }
	// A segment that is off keeps its brightness, and increasing it continues from there
	await t.run('setSegBrightness', { ...step, mode: 'inc' })
	assert.deepEqual(await t.run('setSegBrightness', { ...step, mode: 'dec' }), { seg: { id: 0, bri: 128 } })
	// A preset replaces a brightness that was set just before it
	await t.run('setBrightness', { ...step, targetBrightness: 64 })
	await t.run('loadPreset', { targetPreset: 4 })
	report(t, wled, { bri: 255, ps: 4 })
	assert.deepEqual(await t.run('setBrightness', { ...step, mode: 'dec' }), { bri: 242 })
	// Turned off by setting 0, then on again, WLED returns to the brightness from before
	await t.run('setBrightness', { ...step, targetBrightness: 0 })
	await t.run('setState', { selectedState: 0 })
	assert.deepEqual(await t.run('setBrightness', { ...step, mode: 'dec' }), { bri: 229 })
	// A preset that turns the lights off
	await t.run('loadPreset', { targetPreset: 1 })
	report(t, wled, { on: false, ps: 1 })
	const count = wled.received.length
	await t.actions.setBrightness.callback({ options: { ...step, mode: 'dec' } })
	await sleep(50)
	assert.equal(wled.received.length, count)
	// Loading that preset again leaves the lights off, so dimming still does nothing
	await t.run('loadPreset', { targetPreset: 1 })
	await t.actions.setBrightness.callback({ options: { ...step, mode: 'dec' } })
	await sleep(50)
	assert.equal(wled.received.length, count + 1)
})

test('dimming leaves lights that are off alone', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	const dim = { ...defaults, mode: 'dec', targetPercent: 5, selectedSegment: 0 }
	const sends = async (id, options) => {
		const count = wled.received.length
		await t.actions[id].callback({ options })
		await sleep(50)
		return wled.received.length - count
	}
	wled.message.state.seg[0].on = false
	report(t, wled, { on: false })
	assert.equal(await sends('setBrightness', dim), 0)
	assert.equal(await sends('setSegBrightness', dim), 0)
	// Turning the lights on and dimming them from one button still works
	assert.equal(await sends('setState', { selectedState: 0 }), 1)
	assert.equal(await sends('setBrightness', dim), 1)
	assert.equal(await sends('setSegState', { selectedState: 2, selectedSegment: 0 }), 1)
	assert.equal(await sends('setSegBrightness', dim), 1)
	assert.equal(await sends('setState', { selectedState: 2 }), 1)
	assert.equal(await sends('setBrightness', dim), 0)
})

test('setting one color leaves the others alone', async () => {
	const wled = await fakeWled()
	wled.message.state.seg[0].col = [
		[255, 0, 0, 9],
		[1, 2, 3, 4],
		[5, 6, 7, 8],
	]
	const t = await connect(wled)
	const color = { selectedSegment: 0, slot: 0, color: 0x00ff00, setWhite: false, white: 0 }
	assert.deepEqual((await t.run('setSegColor', color)).seg.col, [[0, 255, 0, 9]])
	assert.deepEqual((await t.run('setSegColor', { ...color, slot: 1, color: 0x0000ff })).seg.col, [[], [0, 0, 255, 4]])
	assert.deepEqual((await t.run('setSegColor', { ...color, slot: 2, setWhite: true, white: 200 })).seg.col, [
		[],
		[],
		[0, 255, 0, 200],
	])
	// The white level that was just set is kept, even before WLED reports it
	assert.deepEqual((await t.run('setSegColor', { ...color, slot: 2 })).seg.col[2], [0, 255, 0, 200])
})

test('stepping through presets keeps up with quick presses and gets past a playlist', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	t.instance.presets = { 1: 'One', 2: 'Two', 4: 'List', 5: 'Five' }
	const next = { direction: 'next', first: 1, last: 10 }
	for (const ps of [2, 4, 5, 1]) assert.deepEqual(await t.run('cyclePreset', next), { ps })
	assert.deepEqual(await t.run('loadPreset', { targetPreset: 4 }), { ps: 4 })
	assert.deepEqual(await t.run('cyclePreset', { ...next, direction: 'previous' }), { ps: 2 })
	// Playlist 4 is running and playing preset 1
	t.instance.expected.clear()
	report(t, wled, { ps: 1, pl: 4 })
	const active = (preset) => t.feedbacks.presetActive.callback({ options: { preset } })
	assert.deepEqual([1, 2, 4].map(active), [true, false, true])
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 5 })
	// WLED ignores a request for the entry the playlist is showing, so the playlist is stopped instead
	const stop = { seg: [{ id: 0, fx: '~0' }], v: true }
	t.instance.expected.clear()
	report(t, wled, { ps: 2, pl: 4 })
	assert.deepEqual(await t.run('cyclePreset', { ...next, direction: 'previous' }), stop)
	report(t, wled, { ps: 2, pl: 4 })
	assert.deepEqual(await t.run('playlistControl', { command: 'stop' }), stop)
	// Changing something by hand makes WLED report no preset, but stepping continues from the last one
	t.instance.expected.clear()
	report(t, wled, { ps: 4, pl: -1 })
	report(t, wled, { ps: -1 })
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 5 })
})

test('stepping through presets continues from the right one after a dropped press', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	t.instance.presets = { 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four' }
	const next = { direction: 'next', first: 1, last: 10 }
	const busy = () => t.instance.messageReceivedFromWebSocket('{"error":3}')
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 2 })
	busy()
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 2 })
	// WLED reports the first of two quick presses, then drops the second
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 3 })
	report(t, wled, { ps: 2 })
	busy()
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 3 })
	report(t, wled, { ps: 3 })
	// An error about something else changes nothing
	busy()
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 4 })
	report(t, wled, { ps: 4 })
	// A press while disconnected isn't sent
	const { ws } = t.instance
	t.instance.ws = undefined
	await t.actions.cyclePreset.callback({ options: next })
	t.instance.ws = ws
	assert.deepEqual(await t.run('cyclePreset', next), { ps: 1 })
})

test('a command that may not have been carried out is logged', async () => {
	const wled = await fakeWled()
	const t = await connect(wled)
	const warnings = () => t.logs.filter((entry) => entry.level === 'warn').map((entry) => entry.message)
	wled.sockets.at(-1).send('{"error":3}')
	await waitFor(() => t.logs.some((entry) => /state update may be missing/.test(entry.message)), 'the debug message')
	assert.equal(warnings().length, 0)
	await t.run('setState', { selectedState: 0 })
	wled.sockets.at(-1).send('{"error":3}')
	await waitFor(() => warnings().some((message) => message.includes('WLED was busy')), 'the warning')
	await t.actions.setSegState.callback({ options: { selectedSegment: 7, selectedState: 0 } })
	assert.match(warnings().at(-1), /Segment 7 not found/)
})

test('ready-made buttons give every option their actions need', async () => {
	const t = await connect(await fakeWled())
	for (const [id, preset] of Object.entries(t.presets)) {
		for (const { actionId, options } of preset.steps.flatMap((step) => Object.values(step).flat())) {
			const expected = t.actions[actionId].options.map((option) => option.id).sort()
			assert.deepEqual(Object.keys(options).sort(), expected, `${id}: ${actionId}`)
		}
	}
})

// Start the module as Companion does
async function startSaved(config = {}, upgradeIndex) {
	const wled = await fakeWled()
	const t = await startModule({ config: { targetIp: wled.host, reconnect: false, ...config }, upgradeIndex })
	cleanups.push(() => t.destroy())
	await waitFor(() => t.variables.preset_name === 'Warm' && t.variables.segment_2_effect_name === 'Blink', 'the state')
	const check = async (run, expected, label) => {
		const count = wled.received.length
		await run()
		await waitFor(() => wled.received.length > count, 'the command')
		assert.deepEqual(wled.received.at(-1), expected, label)
	}
	return { check, t, wled }
}

test('color buttons have text that shows on their color', async () => {
	const t = await connect(await fakeWled())
	for (const id of ['color_white', 'color_warm_white']) assert.equal(t.presets[id].style.color, 0x000000, id)
	assert.equal(t.presets.color_red.style.color, 0xffffff)
})

test('Companion accepts every default and preset', async () => {
	const { t } = await startSaved({ polling: false, interval: 1000 })
	await assertDefinitionsAreValid(t)
})

test('a config from the first version still connects', async () => {
	const { t } = await startSaved({}, -1)
	assert.equal(t.status(), 'ok')
	assert.equal(t.config.interval, 1000)
})

test('buttons saved by older versions do the same as before in Companion', async () => {
	const { check, t } = await startSaved({ polling: false, interval: 1000 })
	const saved = (actionId, options, expected, context) =>
		check(() => t.runSaved(actionId, options, context), expected, `${actionId} ${JSON.stringify(options)}`)
	await saved('setBrightness', { targetBrightness: 200 }, { bri: 200 })
	await saved('setSegBrightness', { selectedSegment: 0, targetBrightness: 80 }, { seg: { id: 0, bri: 80 } })
	const step = { mode: 'dec', targetBrightness: 9, allowOff: true }
	await saved('setBrightness', step, { bri: '~-9' }, { upgradeIndex: 3 })
	const level = { isExpression: true, value: '$(custom:level)' }
	await saved('setBrightness', { targetBrightness: level }, { bri: 64 }, { expressions: { [level.value]: 64 } })
	const color = { selectedSegment: 0, red: 255, green: 128, blue: 0 }
	await saved('setSegColor', color, { seg: { id: 0, col: [[255, 128, 0]] } })
})

test('recovers after the network fails without closing the connection', async () => {
	const timing = { ...WLEDInstance.TIMING }
	Object.assign(WLEDInstance.TIMING, { connect: 300, heartbeat: 100 })
	cleanups.push(() => Object.assign(WLEDInstance.TIMING, timing))
	const wled = await fakeWled()
	const network = await badNetwork(Number(wled.host.split(':')[1]))
	cleanups.push(() => network.close())
	const targetIp = `127.0.0.1:${network.port}`
	const t = await startModule({ config: { targetIp, reconnect: true, polling: false, interval: 1000 } })
	cleanups.push(() => t.destroy())
	await waitFor(() => t.variables.brightness === 128, 'the first state')
	network.freeze()
	wled.message.state.bri = 200
	await waitFor(() => t.status() === 'disconnected', 'the outage')
	// The next attempt, 5 seconds later, connects but gets no answer
	const isStuck = () => t.statuses.at(-1).status === 'connecting'
	for (let i = 0; i < 3 && !isStuck(); i++) await waitFor(isStuck, 'an attempt').catch(() => {})
	assert.ok(isStuck())
	await waitFor(() => t.status() === 'disconnected', 'the attempt to be given up')
	network.restore()
	for (let i = 0; i < 3 && t.status() !== 'ok'; i++)
		await waitFor(() => t.status() === 'ok', 'recovery').catch(() => {})
	await waitFor(() => t.variables.brightness === 200, 'the new state')
})

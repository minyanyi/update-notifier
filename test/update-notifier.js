import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'ava';
import esmock from 'esmock';

const generateSettings = (options = {}) => ({
	pkg: {
		name: 'update-notifier-tester',
		version: '0.0.2',
	},
	distTag: options.distTag,
});

const createConfigStoreMock = initialValues => {
	const instances = [];

	class ConfigStoreMock {
		constructor(name, defaults) {
			this.name = name;
			this.store = new Map(Object.entries({
				...defaults,
				...initialValues,
			}));
			this.deletedKeys = [];
			instances.push(this);
		}

		get(key) {
			return this.store.get(key);
		}

		set(key, value) {
			this.store.set(key, value);
		}

		delete(key) {
			this.deletedKeys.push(key);
			this.store.delete(key);
		}
	}

	return {ConfigStoreMock, instances};
};

const importUpdateNotifier = async (initialConfig = {}, spawn = () => {}) => {
	const {ConfigStoreMock, instances} = createConfigStoreMock(initialConfig);
	const UpdateNotifier = await esmock('../update-notifier.js', {
		'node:child_process': {spawn},
		configstore: ConfigStoreMock,
		'is-in-ci': false,
	});

	return {UpdateNotifier, configStores: instances};
};

let argv;
let configstorePath;

test.beforeEach(() => {
	// Prevents NODE_ENV 'test' default behavior which disables `update-notifier`
	process.env.NODE_ENV = 'ava-test';

	argv = [...process.argv];
});

test.afterEach(() => {
	delete process.env.NO_UPDATE_NOTIFIER;
	process.argv = argv;

	setTimeout(() => {
		try {
			fs.unlinkSync(configstorePath);
		} catch {}
	}, 10_000);
});

test('fetch info', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	const update = await updateNotifier(generateSettings()).fetchInfo();
	console.log(update);
	t.is(update.latest, '0.0.2');
});

test('fetch info with dist-tag', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	const update = await updateNotifier(generateSettings({distTag: '0.0.3-rc1'})).fetchInfo();
	t.is(update.latest, '0.0.3-rc1');
});

test('don\'t initialize configStore when NO_UPDATE_NOTIFIER is set', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	process.env.NO_UPDATE_NOTIFIER = '1';
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('don\'t initialize configStore when --no-update-notifier is set', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	process.argv.push('--no-update-notifier');
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('don\'t initialize configStore when NODE_ENV === "test"', async t => {
	process.env.NODE_ENV = 'test';
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('requires package name and version', async t => {
	const {UpdateNotifier} = await importUpdateNotifier();

	t.throws(() => new UpdateNotifier(), {
		message: 'pkg.name and pkg.version required',
	});
});

test('check uses cached update and clears it', async t => {
	const cachedUpdate = {
		current: '0.0.1',
		latest: '1.0.0',
		type: 'major',
		name: 'update-notifier-tester',
	};
	const {UpdateNotifier, configStores} = await importUpdateNotifier({
		lastUpdateCheck: Date.now(),
		update: cachedUpdate,
	});

	const notifier = new UpdateNotifier(generateSettings());
	notifier.check();

	t.is(notifier.update.current, '0.0.2');
	t.is(notifier.update.latest, '1.0.0');
	t.deepEqual(configStores[0].deletedKeys, ['update']);
	t.is(configStores[0].get('update'), undefined);
});

test('check respects optOut config', async t => {
	let spawned = false;
	const {UpdateNotifier} = await importUpdateNotifier({
		optOut: true,
		lastUpdateCheck: 0,
	}, () => {
		spawned = true;
	});

	const notifier = new UpdateNotifier(generateSettings({updateCheckInterval: 1}));
	notifier.check();

	t.false(spawned);
});

test('check spawns detached update process after interval', async t => {
	t.plan(7);

	let unrefCalled = false;
	const spawn = (command, arguments_, options) => {
		t.is(command, process.execPath);
		t.true(arguments_[0].endsWith(path.join('update-notifier', 'check.js')));
		t.deepEqual(JSON.parse(arguments_[1]), {
			pkg: {
				name: 'update-notifier-tester',
				version: '0.0.2',
			},
			distTag: 'beta',
			updateCheckInterval: 1,
		});
		t.true(options.detached);
		t.is(options.stdio, 'ignore');

		return {
			unref() {
				unrefCalled = true;
			},
		};
	};

	const {UpdateNotifier} = await importUpdateNotifier({
		lastUpdateCheck: 0,
	}, spawn);

	const notifier = new UpdateNotifier({
		...generateSettings({distTag: 'beta'}),
		updateCheckInterval: 1,
	});
	notifier.check();

	t.true(unrefCalled);
	t.is(notifier.update, undefined);
});

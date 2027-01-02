/**
 * Dismissed confirm prompts: one key, unknown ids kept, and memory fallback
 * when storage is blocked, full or holds junk.
 */

import test from 'tape';
import {
	DISMISSED_PROMPTS_KEY,
	dismissedCount,
	dismissPrompt,
	isDismissed,
	resetDismissed,
	subscribeDismissed,
	undismissPrompt,
} from './dismissed-prompts';

const g = globalThis as any;

function memoryStorage(initial: Record<string, string> = {}, failSet = false) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			if (failSet) {
				const error: any = new Error('quota');
				error.name = 'QuotaExceededError';
				throw error;
			}
			map.set(k, v);
		},
		peek: (k: string) => map.get(k) ?? null,
	};
}

test('dismissing saves the id and keeps ids it does not know', t => {
	const storage = memoryStorage({ [DISMISSED_PROMPTS_KEY]: JSON.stringify({ older: true }) });
	g.localStorage = storage;
	t.equal(dismissedCount(), 1, 'the existing id is counted');
	t.equal(isDismissed('older'), true, 'the existing id still counts as dismissed');
	t.equal(isDismissed('a'), false, 'a new id is not dismissed yet');

	dismissPrompt('a');
	t.equal(isDismissed('a'), true, 'the new id is dismissed');
	t.equal(dismissedCount(), 2, 'both ids are counted');
	t.deepEqual(JSON.parse(storage.peek(DISMISSED_PROMPTS_KEY)!), { older: true, a: true }, 'both ids are saved');

	dismissPrompt('a');
	t.equal(dismissedCount(), 2, 'dismissing twice changes nothing');

	resetDismissed();
	t.equal(dismissedCount(), 0, 'reset clears the count');
	t.equal(isDismissed('older'), false, 'reset clears the older id');
	t.deepEqual(JSON.parse(storage.peek(DISMISSED_PROMPTS_KEY)!), {}, 'reset writes an empty object');
	t.end();
});

test('undismiss clears one id and a later dismiss does not write it back', t => {
	g.localStorage = memoryStorage();
	resetDismissed();
	dismissPrompt('stop-optimizer');
	dismissPrompt('leave-during-run');
	t.equal(isDismissed('leave-during-run'), true, 'dismissed first');
	undismissPrompt('leave-during-run');
	t.equal(isDismissed('leave-during-run'), false, 'undismiss clears the cached id');
	t.deepEqual(JSON.parse(g.localStorage.peek(DISMISSED_PROMPTS_KEY)!), { 'stop-optimizer': true }, 'the key drops only that id');
	dismissPrompt('stop-compare');
	t.equal(isDismissed('leave-during-run'), false, 'the next dismiss does not bring it back');
	t.deepEqual(JSON.parse(g.localStorage.peek(DISMISSED_PROMPTS_KEY)!), { 'stop-optimizer': true, 'stop-compare': true }, 'only the dismissed ids are stored');

	const second = memoryStorage({ [DISMISSED_PROMPTS_KEY]: JSON.stringify({ older: true, gone: true }) });
	g.localStorage = second;
	t.equal(isDismissed('gone'), true, 'loaded from storage');
	undismissPrompt('gone');
	t.deepEqual(JSON.parse(second.peek(DISMISSED_PROMPTS_KEY)!), { older: true }, 'the unknown saved id stays while one is cleared');
	dismissPrompt('new');
	t.deepEqual(JSON.parse(second.peek(DISMISSED_PROMPTS_KEY)!), { older: true, new: true }, 'a later dismiss keeps the cleared id out');
	t.end();
});

test('junk in the key is ignored', t => {
	g.localStorage = memoryStorage({ [DISMISSED_PROMPTS_KEY]: '{"a":true' });
	t.equal(dismissedCount(), 0, 'broken JSON counts as nothing');
	dismissPrompt('a');
	t.equal(isDismissed('a'), true, 'dismissing still works');
	t.deepEqual(JSON.parse(g.localStorage.peek(DISMISSED_PROMPTS_KEY)!), { a: true }, 'the key is rewritten clean');

	g.localStorage = memoryStorage({ [DISMISSED_PROMPTS_KEY]: '["a","b"]' });
	t.equal(dismissedCount(), 0, 'an array counts as nothing');
	g.localStorage = memoryStorage({ [DISMISSED_PROMPTS_KEY]: '{"a":"yes","b":true}' });
	t.equal(isDismissed('a'), false, 'only true values count');
	t.equal(isDismissed('b'), true, 'a true value counts');
	t.end();
});

test('a blocked storage keeps dismissals for this page', t => {
	// Start from an empty page so earlier tests leave no memory behind.
	g.localStorage = memoryStorage();
	resetDismissed();
	Object.defineProperty(g, 'localStorage', {
		configurable: true,
		get() {
			throw new Error('storage blocked');
		},
	});
	try {
		t.equal(isDismissed('x'), false, 'nothing is dismissed at first');
		dismissPrompt('x');
		t.equal(isDismissed('x'), true, 'dismissing works in memory');
		t.equal(dismissedCount(), 1, 'the count comes from memory');
		resetDismissed();
		t.equal(isDismissed('x'), false, 'reset works in memory');
		t.equal(dismissedCount(), 0, 'the count clears');
		t.end();
	} finally {
		Object.defineProperty(g, 'localStorage', { configurable: true, writable: true, value: memoryStorage() });
	}
});

test('a full storage keeps dismissals for this page', t => {
	const storage = memoryStorage({}, true);
	g.localStorage = storage;
	t.equal(isDismissed('build-replace'), false, 'nothing is dismissed at first');
	dismissPrompt('build-replace');
	t.equal(isDismissed('build-replace'), true, 'the dismissal holds after the write fails');
	t.equal(dismissedCount(), 1, 'the count still counts it');
	resetDismissed();
	t.equal(isDismissed('build-replace'), false, 'reset clears it');
	dismissPrompt('team-delete');
	t.equal(isDismissed('team-delete'), true, 'a later dismissal also holds');
	t.equal(isDismissed('build-replace'), false, 'the reset id stays cleared');
	t.end();
});

test('listeners hear dismiss and reset', t => {
	g.localStorage = memoryStorage();
	resetDismissed();
	let calls = 0;
	const stop = subscribeDismissed(() => calls++);
	dismissPrompt('shared');
	t.equal(calls, 1, 'dismiss notifies');
	dismissPrompt('shared');
	t.equal(calls, 1, 'a repeat dismiss does not notify');
	resetDismissed();
	t.equal(calls, 2, 'reset notifies');
	stop();
	dismissPrompt('after-stop');
	t.equal(calls, 2, 'unsubscribe stops the notices');
	t.end();
});

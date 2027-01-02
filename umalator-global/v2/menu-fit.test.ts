import test from 'tape';
import { placeMenu } from './components/menu-fit';
import { claimTip, releaseTip } from './components/tip-hub';
import { menuKeyMove, usesArrows } from './components/menu-keys';
import { MENU_LAYERS, DRAWER_LAYERS, layerWasOpen, noteEscape } from './components/escape-layers';
import { lockPageScroll } from './components/scroll-lock';

const trigger = (top: number, bottom: number, left = 100, right = 200) => ({ top, bottom, left, right });

test('placeMenu puts a menu below when it fits', (t) => {
	const p = placeMenu({
		trigger: trigger(100, 134),
		viewport: { width: 800, height: 600 },
		menu: { width: 180, height: 200 },
	});
	t.equal(p.flipped, false, 'not flipped');
	t.equal(p.top, 138, 'below the trigger with the gap');
	t.equal(p.left, 100, 'left aligned with the trigger');
	t.equal(p.maxHeight, 454, 'capped at the space below');
	t.end();
});

test('placeMenu flips up when the above side has more room', (t) => {
	const p = placeMenu({
		trigger: trigger(500, 530),
		viewport: { width: 800, height: 600 },
		menu: { width: 180, height: 200 },
	});
	t.equal(p.flipped, true, 'flipped');
	t.equal(p.top, 296, 'bottom sits at the trigger top minus the gap');
	t.equal(p.maxHeight, 488, 'capped at the space above');
	t.end();
});

test('placeMenu limits the height to the larger side and stays in the viewport', (t) => {
	const p = placeMenu({
		trigger: trigger(100, 130),
		viewport: { width: 800, height: 200 },
		menu: { width: 180, height: 150 },
	});
	t.equal(p.flipped, true, 'more room above');
	t.equal(p.maxHeight, 88, 'cap is the space above');
	t.equal(p.top, 8, 'top stays at the margin');
	const below = placeMenu({
		trigger: trigger(80, 110),
		viewport: { width: 800, height: 200 },
		menu: { width: 180, height: 150 },
	});
	t.equal(below.flipped, false, 'more room below');
	t.equal(below.maxHeight, 78, 'cap is the space below');
	t.equal(below.top + Math.min(150, below.maxHeight), 192, 'bottom stays at the margin');
	t.end();
});

test('placeMenu clamps horizontally for left, right and stretched menus', (t) => {
	const right = placeMenu({
		trigger: trigger(10, 40, 10, 40),
		viewport: { width: 800, height: 600 },
		menu: { width: 180, height: 100 },
		align: 'right',
	});
	t.equal(right.left, 8, 'right-aligned menu is pushed inside the left edge');
	const left = placeMenu({
		trigger: trigger(10, 40, 760, 790),
		viewport: { width: 800, height: 600 },
		menu: { width: 180, height: 100 },
	});
	t.equal(left.left, 612, 'left-aligned menu is pushed inside the right edge');
	const stretch = placeMenu({
		trigger: trigger(10, 40, 20, 120),
		viewport: { width: 800, height: 600 },
		menu: { width: 300, height: 100 },
		align: 'stretch',
	});
	t.equal(stretch.left, 20, 'stretched menu starts at the trigger');
	t.equal(stretch.width, 100, 'stretched menu matches the trigger width');
	const wide = placeMenu({
		trigger: trigger(10, 40, 20, 300),
		viewport: { width: 320, height: 600 },
		menu: { width: 1000, height: 100 },
		align: 'left',
	});
	t.equal(wide.width, 304, 'wide menu is limited to the viewport');
	t.equal(wide.left, 8, 'wide menu starts at the margin');
	t.end();
});

test('one hover tip is active at a time', (t) => {
	const first = Symbol('first');
	const second = Symbol('second');
	let firstClosed = 0;
	let secondClosed = 0;
	claimTip(first, () => { firstClosed++; });
	claimTip(second, () => { secondClosed++; });
	t.equal(firstClosed, 1, 'opening the second closes the first');
	t.equal(secondClosed, 0, 'the second stays open');
	releaseTip(first);
	claimTip(Symbol('third'), () => { secondClosed++; });
	t.equal(secondClosed, 1, 'releasing the first did not clear the second');
	releaseTip(second);
	t.end();
});

test('menuKeyMove walks a menu with the arrows, Home and End', (t) => {
	const at = (key: string, index: number, over = {}) => menuKeyMove({ key, shift: false, index, count: 4, walk: false, ownsArrows: false, ...over });
	t.equal(at('ArrowDown', -1), 0, 'Down from the trigger goes to the first');
	t.equal(at('ArrowUp', -1), 3, 'Up from the trigger goes to the last');
	t.equal(at('ArrowDown', 1), 2, 'Down');
	t.equal(at('ArrowUp', 1), 0, 'Up');
	t.equal(at('ArrowDown', 3), 3, 'stops at the last');
	t.equal(at('ArrowUp', 0), 0, 'stops at the first');
	t.equal(at('Home', 2), 0, 'Home');
	t.equal(at('End', 0), 3, 'End');
	t.equal(at('a', 0), null, 'other keys are left alone');
	t.equal(at('ArrowDown', -1, { count: 0 }), null, 'an empty menu ignores arrows');
	t.equal(at('ArrowDown', 1, { ownsArrows: true }), null, 'a number box keeps its arrows');
	t.equal(at('Home', 1, { ownsArrows: true }), null, 'and its Home');
	t.end();
});

test('menuKeyMove leaves a menu with Tab', (t) => {
	const tab = (index: number, shift: boolean, walk: boolean) => menuKeyMove({ key: 'Tab', shift, index, count: 3, walk, ownsArrows: true });
	t.equal(tab(0, false, false), 'leave', 'a plain menu closes at once');
	t.equal(tab(1, true, false), 'leave', 'backwards too');
	t.equal(tab(0, false, true), 1, 'a menu of controls walks them, from a number box too');
	t.equal(tab(1, true, true), 0, 'and back');
	t.equal(tab(2, false, true), 'leave', 'then leaves past the last');
	t.equal(tab(0, true, true), 'leave', 'or before the first');
	t.equal(tab(-1, false, true), 0, 'Tab from the trigger goes in');
	t.equal(tab(-1, true, true), 'leave', 'Shift+Tab from the trigger goes on');
	t.end();
});

test('usesArrows names the controls that need the arrows', (t) => {
	for (const [tag, type] of [['INPUT', 'number'], ['INPUT', 'range'], ['INPUT', 'text'], ['INPUT', 'radio'], ['SELECT', ''], ['TEXTAREA', '']]) t.ok(usesArrows(tag, type), `${tag} ${type}`);
	for (const [tag, type] of [['BUTTON', 'button'], ['INPUT', 'checkbox'], ['A', '']]) t.notOk(usesArrows(tag, type), `${tag} ${type}`);
	t.end();
});

/** Runs `body` with a stand-in document, then puts the old one back. */
function withDocument(doc: unknown, body: () => void) {
	const g = globalThis as any;
	const had = 'document' in g, old = g.document;
	g.document = doc;
	try { body(); } finally { if (had) g.document = old; else delete g.document; }
}

test('Escape remembers what was open when it was pressed', (t) => {
	let open = ['.v2-dropdown-menu'];
	const doc = { querySelectorAll: (sel: string) => open.filter((c) => sel.split(', ').includes(c)).map((c) => ({ matches: (s: string) => s.split(', ').includes(c) })) };
	withDocument(doc, () => {
		const press = () => { const e = { key: 'Escape' } as KeyboardEvent; noteEscape(e); return e; };
		const first = press();
		open = [];
		t.ok(layerWasOpen(first, MENU_LAYERS), 'a menu that closed first still counts');
		t.notOk(layerWasOpen(press(), MENU_LAYERS), 'the next press finds nothing open');
		open = ['.v2-tooltip'];
		const tip = press();
		t.notOk(layerWasOpen(tip, MENU_LAYERS), 'a tooltip does not hold a dialog open');
		t.ok(layerWasOpen(tip, DRAWER_LAYERS), 'it does close before the drawer');
		open = ['.v2-modal-overlay'];
		const modal = press();
		t.notOk(layerWasOpen(modal, MENU_LAYERS), 'a dialog is not a menu');
		t.ok(layerWasOpen(modal, DRAWER_LAYERS), 'it closes before the drawer');
	});
	t.end();
});

test('page scroll stays locked until the last dialog lets go', (t) => {
	const style = { overflow: '' };
	withDocument({ body: { style } }, () => {
		const outer = lockPageScroll();
		const inner = lockPageScroll();
		t.equal(style.overflow, 'hidden', 'locked');
		inner();
		inner();
		t.equal(style.overflow, 'hidden', 'the outer dialog still holds it');
		outer();
		t.equal(style.overflow, '', 'free again');
	});
	t.end();
});

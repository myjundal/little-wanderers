import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

test('waiver notices use a modal dialog with explicit acknowledgement and dismiss without clearing their parent form', () => {
  for (const kind of ['success', 'incomplete', 'error']) {
    const effects = [], refs = [];
    let notice = { kind, message: 'Submission status', details: kind === 'success' ? undefined : ['Please review your signature.'] }, dismissed = 0;
    const native = { open: false, shows: 0, closes: 0, showModal() { this.open = true; this.shows++; }, close() { this.open = false; this.closes++; } };
    const react = { useRef: () => { const ref = { current: native }; refs.push(ref); return ref; }, useEffect: fn => effects.push(fn) };
    const Dialog = loadModule('src/components/waivers/WaiverSubmissionDialog.tsx', { react, '@/app/landing/waiver/waiver.module.css': {} }, { React }).default;
    const render = () => { const tree = Dialog({ notice, onDismiss: () => { dismissed++; notice = null; } }); effects.splice(0).forEach(fn => fn()); return tree; };
    const tree = render();
    assert.equal(native.open, true); assert.equal(native.shows, 1);
    assert.equal(tree.type, 'dialog'); assert.equal(tree.props.role, kind === 'success' ? 'dialog' : 'alertdialog');
    const nodes = [];
    const visit = node => { if (Array.isArray(node)) return node.forEach(visit); if (!React.isValidElement(node)) return; nodes.push(node); visit(node.props.children); };
    visit(tree);
    assert(nodes.some(node => node.props.id === tree.props['aria-labelledby']));
    assert(nodes.some(node => node.props.id === tree.props['aria-describedby']));
    const button = nodes.find(node => node.type === 'button');
    assert.equal(button.props.type, 'button'); assert.equal(button.props.autoFocus, true);
    button.props.onClick(); render();
    assert.equal(dismissed, 1); assert.equal(native.open, false); assert.equal(native.closes, 1);
    notice = { kind, message: 'Another attempt' }; render();
    assert.equal(native.shows, 2);
    let prevented = false;
    tree.props.onCancel({ preventDefault() { prevented = true; } }); render();
    assert.equal(prevented, true); assert.equal(dismissed, 2); assert.equal(native.open, false);
  }
});

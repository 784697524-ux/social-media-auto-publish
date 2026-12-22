/**
 * US keyboard layout for key presses (#2751).
 *
 * CDP `Input.dispatchKeyEvent` does not derive `code` / `keyCode` from `key`,
 * and Chrome only emits `keypress` (and runs Enter's implicit form submission
 * or newline insertion) when `text` is set. Every key press path — native CDP
 * and the synthetic DOM fallback — resolves its key through this one table so
 * pages see the same fields a physical key press produces. Values follow the
 * layout Chrome DevTools / Puppeteer (`USKeyboardLayout`) use.
 */
export interface KeyDescription {
    key: string;
    code?: string;
    keyCode?: number;
    text?: string;
    location?: number;
}
/** CDP `modifiers` bit flags. */
export declare const KEY_MODIFIER_FLAGS: {
    readonly Alt: 1;
    readonly Ctrl: 2;
    readonly Meta: 4;
    readonly Shift: 8;
};
/**
 * Describe the key event a physical US-layout key press of `name` produces
 * under `modifiers` (CDP bit flags). Unknown names keep `key` as given; a
 * single unknown character (CJK, emoji, accented letters) still carries text.
 */
export declare function describeKey(name: string, modifiers?: number): KeyDescription;
/** Convert modifier names ("Ctrl", "Control", "Meta", "Alt", "Shift") to CDP flags. */
export declare function keyModifierFlags(modifiers: string[]): number;
/**
 * Build the keyDown / keyUp `Input.dispatchKeyEvent` params for one key press.
 * Like Puppeteer, keys without text use `rawKeyDown`; keys with text use
 * `keyDown`, which makes Chrome emit the `keypress` phase.
 */
export declare function cdpKeyPressEvents(name: string, modifiers?: number): {
    keyDown: Record<string, unknown>;
    keyUp: Record<string, unknown>;
};

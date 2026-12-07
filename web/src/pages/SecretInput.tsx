import { PasswordInput, type PasswordInputProps } from '@mantine/core';

const DOT = '•';
export const SHOWN = DOT.repeat(8);

/**
 * What the typed text becomes after an edit of the box, which always shows exactly eight bullets (so the length of the password is never shown).
 * `shown` is what the box held, `edited` what it holds now. Typing and pasting add to the end; Backspace takes characters off the end;
 * text with no bullets in it (a password manager filling the box, or typing over a selection) replaces the password.
 */
export function editSecret(current: string, shown: string, edited: string): string {
  if (edited === '') return '';
  const bullets = [...edited].filter((c) => c === DOT).length;
  const rest = [...edited].filter((c) => c !== DOT).join('');
  if (bullets === 0) return rest;
  if (rest === '' && edited.length < shown.length) return current.slice(0, Math.max(0, current.length - (shown.length - edited.length)));
  return current + rest;
}

interface Props extends Omit<PasswordInputProps, 'value' | 'onChange' | 'rightSection'> {
  /** The password typed on this screen ('' when none has been typed). */
  value: string;
  /** True when a password is already saved, so the box shows the bullets even before anything is typed. */
  isSet?: boolean;
  onChange: (value: string) => void;
}

/** A password box that always shows eight bullets whenever it holds a password, typed or saved, whatever its length. */
export function SecretInput({ value, isSet = false, onChange, ...rest }: Props) {
  const shown = value !== '' || isSet ? SHOWN : '';
  return <PasswordInput {...rest} rightSection={<span />} value={shown} onChange={(e) => onChange(editSecret(value, shown, e.currentTarget.value))} />;
}

import { useState } from 'react';
import { PasswordInput, type PasswordInputProps } from '@mantine/core';

const DOT = '•';
/** What a password box shows when it is not being edited, whatever the length of the password. */
export const SHOWN = DOT.repeat(8);

interface Props extends Omit<PasswordInputProps, 'value' | 'onChange' | 'rightSection' | 'onFocus' | 'onBlur'> {
  /** The password typed on this screen ('' when none has been typed). */
  value: string;
  /** True when a password is already saved. */
  isSet?: boolean;
  onChange: (value: string) => void;
}

/**
 * A password box. While it is being edited it works like any other: one bullet for each character, so the length is right however long the password is.
 * When it loses focus it shows eight bullets, whatever the length, whenever it holds a password (typed, or saved on the server).
 * A saved password is shown as the eight bullets on focus too, until the user deletes or replaces them; the saved one is kept if they leave the box empty.
 */
export function SecretInput({ value, isSet = false, onChange, placeholder, ...rest }: Props) {
  const [focused, setFocused] = useState(false);
  /** The user has deleted the eight bullets that stand for the saved password. */
  const [cleared, setCleared] = useState(false);
  const standIn = value === '' && isSet && !cleared; // the bullets are only a stand-in for the saved password
  const holds = value !== '' || isSet;
  const shown = !focused ? (holds ? SHOWN : '') : standIn ? SHOWN : value;
  const edit = (edited: string) => {
    if (standIn) {
      // typing over the stand-in bullets, or deleting them
      const typed = [...edited].filter((c) => c !== DOT).join('');
      if (typed === '') setCleared(true); else { setCleared(true); onChange(typed); }
      return;
    }
    onChange(edited);
  };
  return (
    <PasswordInput {...rest} rightSection={<span />} value={shown} onChange={(e) => edit(e.currentTarget.value)}
      placeholder={focused && cleared && value === '' && isSet ? 'Type a new password, or leave empty to keep the saved one' : placeholder}
      onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setCleared(false); }} />
  );
}

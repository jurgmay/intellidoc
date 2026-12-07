import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { theme } from '../theme';
import { editSecret, SecretInput, SHOWN } from './SecretInput';

describe('editSecret', () => {
  it('adds typed text, takes characters off the end on Backspace, and replaces on text with no bullets', () => {
    expect(editSecret('', '', 'a')).toBe('a');
    expect(editSecret('abc', SHOWN, `${SHOWN}d`)).toBe('abcd');
    expect(editSecret('abc', SHOWN, SHOWN.slice(1))).toBe('ab');
    expect(editSecret('abc', SHOWN, '')).toBe('');
    expect(editSecret('abc', SHOWN, 'fresh-one')).toBe('fresh-one');
    expect(editSecret('', SHOWN, SHOWN.slice(1))).toBe('');
  });
});

function Harness({ isSet = false, start = '' }: { isSet?: boolean; start?: string }) {
  const [v, setV] = useState(start);
  return <MantineProvider theme={theme}><SecretInput label="Password" value={v} isSet={isSet} onChange={setV} /><output data-testid="real">{v}</output></MantineProvider>;
}

describe('SecretInput', () => {
  it('shows eight bullets however long the password is, and keeps the real password', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByLabelText('Password');
    expect(box).toHaveValue('');
    await user.type(box, 'a');
    expect(box).toHaveValue(SHOWN);
    await user.type(box, 'a-much-longer-password-than-eight');
    expect(box).toHaveValue(SHOWN);
    expect(screen.getByTestId('real')).toHaveTextContent('aa-much-longer-password-than-eight');
    await user.type(box, '{Backspace}{Backspace}');
    expect(screen.getByTestId('real')).toHaveTextContent('aa-much-longer-password-than-eig');
    expect(box).toHaveAttribute('type', 'password');
  });
  it('shows eight bullets for a saved password before anything is typed, and a typed one replaces it', async () => {
    const user = userEvent.setup();
    render(<Harness isSet />);
    const box = screen.getByLabelText('Password');
    expect(box).toHaveValue(SHOWN);
    expect(screen.getByTestId('real')).toBeEmptyDOMElement();
    await user.type(box, 'new');
    expect(screen.getByTestId('real')).toHaveTextContent('new');
    expect(box).toHaveValue(SHOWN);
  });
});

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { theme } from '../theme';
import { SecretInput, SHOWN } from './SecretInput';

function Harness({ isSet = false }: { isSet?: boolean }) {
  const [v, setV] = useState('');
  return <MantineProvider theme={theme}><SecretInput label="Password" value={v} isSet={isSet} onChange={setV} /><button>elsewhere</button><output data-testid="real">{v}</output></MantineProvider>;
}
const dots = (n: number) => '•'.repeat(n);

describe('SecretInput', () => {
  it('shows one bullet for each letter while typing, and eight when the box loses focus', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByLabelText('Password');
    await user.click(box);
    await user.keyboard('abc');
    expect(box).toHaveValue('abc'); // the browser draws one bullet for each character
    await user.keyboard('defghijklmnop');
    expect(box).toHaveValue('abcdefghijklmnop');
    expect(screen.getByTestId('real')).toHaveTextContent('abcdefghijklmnop');
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(box).toHaveValue(SHOWN);
    await user.click(box);
    expect(box).toHaveValue('abcdefghijklmnop');
  });
  it('is empty while it holds no password', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByLabelText('Password');
    await user.click(box); await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(box).toHaveValue('');
  });
  it('shows eight bullets for a saved password, which can be deleted or typed over', async () => {
    const user = userEvent.setup();
    render(<Harness isSet />);
    const box = screen.getByLabelText('Password');
    expect(box).toHaveValue(SHOWN);
    await user.click(box);
    expect(box).toHaveValue(SHOWN);
    await user.tab(); await user.click(box);
    await user.keyboard('{Control>}a{/Control}{Delete}');
    expect(box).toHaveValue('');
    expect(box).toHaveAttribute('placeholder', expect.stringMatching(/leave empty to keep the saved one/));
    expect(screen.getByTestId('real')).toBeEmptyDOMElement();
    await user.click(screen.getByRole('button', { name: 'elsewhere' })); // nothing typed: the saved password is kept
    expect(box).toHaveValue(SHOWN);
    await user.click(box);
    await user.keyboard('{Control>}a{/Control}new-password');
    expect(box).toHaveValue('new-password');
    expect(screen.getByTestId('real')).toHaveTextContent('new-password');
    await user.tab();
    expect(box).toHaveValue(SHOWN);
  });
  it('lets a typed password be selected and deleted', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const box = screen.getByLabelText('Password');
    await user.click(box);
    await user.keyboard('secret{Control>}a{/Control}{Delete}');
    expect(box).toHaveValue('');
    expect(screen.getByTestId('real')).toBeEmptyDOMElement();
  });
  it('is a password box', () => {
    render(<Harness />);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(dots(8)).toBe(SHOWN);
  });
});

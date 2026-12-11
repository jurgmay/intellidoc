import { render, screen } from '@testing-library/react';
import { Button, MantineProvider } from '@mantine/core';
import { describe, expect, it } from 'vitest';
import { theme } from './theme';

describe('theme', () => {
  it('sets the weight of every kind of button to 400', () => {
    render(<MantineProvider theme={theme}>
      <Button>Filled</Button><Button variant="default">Default</Button><Button variant="subtle">Subtle</Button><Button variant="light" color="red">Light</Button><Button variant="outline" size="xs">Small</Button>
    </MantineProvider>);
    for (const name of ['Filled', 'Default', 'Subtle', 'Light', 'Small']) expect(screen.getByRole('button', { name })).toHaveStyle({ fontWeight: '400' });
  });
});

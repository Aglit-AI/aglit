/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';

import { UnmanagedEmployeeSetup } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';

const ownerEmail = 'owner@example.com';
const providerOptions = [
  { value: 'codex' as const, label: 'Codex', models: ['gpt-6-astra', 'gpt-5.5'] },
  { value: 'grok' as const, label: 'Grok', models: ['grok-4.6'] },
  { value: 'claude' as const, label: 'Claude', models: ['claude-opus-4-6'] },
];

describe('unmanaged employee account picker', () => {
  it('keeps None separate from local submission and only invokes an explicit sign-in handler', async () => {
    const onSubmit = jest.fn(async () => undefined);
    const onConnectExistingDevices = jest.fn(async () => undefined);
    render(
      createElement(UnmanagedEmployeeSetup, {
        hardwareDisplayName: 'MacBook Pro M1',
        ownerEmail,
        providerOptions,
        configurationAvailable: true,
        onSubmit,
        onConnectExistingDevices,
        initialExecutionTarget: 'none',
      })
    );

    expect(screen.queryByLabelText('Employee name')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up locally' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to connect devices' }));
    await waitFor(() => expect(onConnectExistingDevices).toHaveBeenCalledTimes(1));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: /Virtual Machine/ }));
    expect(screen.getByRole('button', { name: 'Set up locally' })).toHaveProperty('disabled', true);
  });

  it('never submits On Device without verified host readiness', () => {
    const onSubmit = jest.fn(async () => undefined);
    render(
      createElement(UnmanagedEmployeeSetup, {
        hardwareDisplayName: 'MacBook Pro M1',
        ownerEmail,
        providerOptions,
        onSubmit,
        initialExecutionTarget: 'host',
      })
    );

    expect(screen.getByText(/On Device is not isolated/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up locally' })).toHaveProperty('disabled', true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('keeps account selection and submission disabled without the configuration backend', () => {
    const onSubmit = jest.fn(async () => undefined);
    render(
      createElement(UnmanagedEmployeeSetup, {
        hardwareDisplayName: 'MacBook Pro M1',
        ownerEmail,
        providerOptions,
        onSubmit,
        initialProviderAccountIds: ['codex-1'],
        availableProviderAccounts: [
          {
            id: 'codex-1',
            provider: 'codex',
            models: ['gpt-6-astra'],
            label: 'Primary',
            ownerEmail,
          },
          { id: 'codex-2', provider: 'codex', models: ['gpt-5.5'], label: 'Backup', ownerEmail },
        ],
      })
    );

    fireEvent.change(screen.getByLabelText('Owner vault account'), {
      target: { value: 'codex-2' },
    });
    expect(screen.getByRole('button', { name: 'Add account' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Set up locally' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Set up locally' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('adds multiple owner accounts and uses the canonical default until the model is overridden', async () => {
    const onSubmit = jest.fn(async () => undefined);
    render(
      createElement(UnmanagedEmployeeSetup, {
        hardwareDisplayName: 'MacBook Pro M1',
        ownerEmail,
        providerOptions,
        configurationAvailable: true,
        onSubmit,
        availableProviderAccounts: [
          {
            id: 'codex-1',
            provider: 'codex',
            models: ['gpt-6-astra'],
            label: 'Primary',
            ownerEmail,
          },
          { id: 'codex-2', provider: 'codex', models: ['gpt-5.5'], label: 'Backup', ownerEmail },
          { id: 'grok-1', provider: 'grok', models: ['grok-4.6'], label: 'Research', ownerEmail },
          {
            id: 'other-codex',
            provider: 'codex',
            models: ['gpt-6-astra'],
            label: 'Private',
            ownerEmail: 'other@example.com',
          },
        ],
      })
    );

    const accountPicker = screen.getByLabelText('Owner vault account');
    for (const accountId of ['codex-1', 'codex-2', 'grok-1']) {
      fireEvent.change(accountPicker, { target: { value: accountId } });
      fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    }
    expect(screen.queryByText('Private')).toBeNull();
    expect(screen.getByRole('option', { name: 'Default · gpt-6-astra' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Grok · grok-4.6' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Employee name'), {
      target: { value: 'Research assistant' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set up locally' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'codex',
        model: 'gpt-6-astra',
        providerAccountIds: ['codex-1', 'codex-2', 'grok-1'],
      })
    );

    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'grok:grok-4.6' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set up locally' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'grok', model: 'grok-4.6' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove Research from setup' }));
    expect(screen.queryByRole('option', { name: 'Grok · grok-4.6' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set up locally' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(3));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'codex',
        model: 'gpt-6-astra',
        providerAccountIds: ['codex-1', 'codex-2'],
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove Primary from setup' }));
    expect(screen.getByRole('option', { name: 'Default · gpt-5.5' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up locally' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(4));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: 'gpt-5.5', providerAccountIds: ['codex-2'] })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Backup from setup' }));
    expect(screen.getByLabelText('Model')).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Set up locally' })).toHaveProperty('disabled', true);
  });
});

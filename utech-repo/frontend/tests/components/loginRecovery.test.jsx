import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from '../../src/pages/auth/Login';

beforeEach(() => {
  const api = globalThis.__apiMock;
  api.post.mockReset();
  api.post.mockResolvedValue({ data: { ok: true, devCode: '482913' } });
});

describe('self-service password recovery', () => {
  it('does not request a reset code until a valid email is entered', async () => {
    render(<MemoryRouter><Login /></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send reset code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email is required');
    expect(globalThis.__apiMock.post).not.toHaveBeenCalled();
  });

  it('requests a code, validates the confirmation, and posts a single-use reset', async () => {
    render(<MemoryRouter><Login /></MemoryRouter>);

    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'operator@utech.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset code' }));

    await waitFor(() => expect(globalThis.__apiMock.post).toHaveBeenCalledWith(
      '/auth/otp/request', { email: 'operator@utech.test', purpose: 'reset' },
    ));
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reset code')).toHaveValue('482913');

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'NewPassword123' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'Different123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('do not match');
    expect(globalThis.__apiMock.post).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'NewPassword123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(globalThis.__apiMock.post).toHaveBeenCalledWith(
      '/auth/password/reset', {
        email: 'operator@utech.test', code: '482913', newPassword: 'NewPassword123',
      },
    ));
    expect(await screen.findByRole('button', { name: 'Forgot password?' })).toBeInTheDocument();
  });
});

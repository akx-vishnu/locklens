// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

// jsdom has no fetch for local assets, so the parser loads itself from disk.
vi.mock('./loadParser', () => ({ loadParser: () => Promise.resolve() }));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const editor = () => screen.getByLabelText('Migration SQL') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(editor(), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('App', () => {
  it('opens with a worked example and its queue simulation', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Add column coupon_code on orders' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'The queue' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /queries had to wait for a lock/ })).toBeTruthy();
  });

  it('shows the syntax error with its line and keeps the last result', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Add column coupon_code on orders' });
    type('SELECT 1;\nALTER TABEL x;');
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Line 2: /);
    expect(screen.getByRole('heading', { name: 'Add column coupon_code on orders' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Copy PR report' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows an empty state after Clear', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'The queue' });
    click('Clear');
    expect(await screen.findByText(/No statements yet/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'The queue' })).toBeNull();
  });

  it('switches examples and locks the transaction option when the script has BEGIN', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'The queue' });
    click('Risky release');
    await waitFor(() => expect(screen.getByRole('checkbox')).toHaveProperty('disabled', true));
    expect(screen.getAllByText('Stop').length).toBeGreaterThan(0);
  });

  it('reports a timeout instead of a pile-up for the careful version', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'The queue' });
    click('The careful version');
    expect(await screen.findByText('timed out')).toBeTruthy();
  });

  it('copies a share link that carries the SQL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<App />);
    click('Share link');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#sql=')));
    expect(await screen.findByText(/Link copied/)).toBeTruthy();
  });
});

import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/shared/ui/Dialog';

function Controlled() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>افتح</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>عنوان</DialogTitle>
          <DialogDescription>وصف</DialogDescription>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe('overlay focus return', () => {
  it('returns focus to a plain button that opened a controlled dialog', async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const btn = screen.getByRole('button', { name: 'افتح' });
    await user.click(btn);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(btn).toHaveFocus());
  });
});

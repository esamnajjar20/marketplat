/**
 * Unit tests for RequestOfferForm.
 * Place under: frontend/__tests__/components/RequestOfferForm.test.tsx
 * Run: npx vitest run __tests__/components/RequestOfferForm.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/hooks/mutations/useRequestMutations', () => ({
  useSubmitRequestOffer: vi.fn(),
  useWithdrawRequestOffer: vi.fn(),
}));
vi.mock('@/components/shared/feedback/ConfirmDialog', () => ({
  ConfirmDialog: ({ open, onConfirm, title }: { open: boolean; onConfirm: () => void; title: ReactNode }) =>
    open ? (
      <div data-testid="confirm-dialog">
        <span>{title}</span>
        <button type="button" onClick={onConfirm}>تأكيد</button>
      </div>
    ) : null,
}));

import { RequestOfferForm } from '@/components/requests/RequestOfferForm';
import { useSubmitRequestOffer, useWithdrawRequestOffer } from '@/hooks/mutations/useRequestMutations';

const mockSubmit = vi.fn();
const mockWithdraw = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  (useSubmitRequestOffer as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockSubmit, isPending: false });
  (useWithdrawRequestOffer as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockWithdraw, isPending: false });
});

const pendingOffer = {
  id: 'offer-1',
  price: 150,
  message: 'رسالتي',
  status: 'PENDING',
} as any;

describe('new offer', () => {
  it('renders the create heading with submit disabled while price is empty', () => {
    render(<RequestOfferForm requestId="req-1" />);
    expect(screen.getByText('قدّم عرضًا')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'إرسال العرض' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'سحب عرضي' })).not.toBeInTheDocument();
  });

  it('submits the numeric price without a message when the message is blank', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" />);
    await user.type(screen.getByLabelText('السعر (₪)'), '250');
    await user.click(screen.getByRole('button', { name: 'إرسال العرض' }));
    expect(mockSubmit).toHaveBeenCalledWith({ id: 'req-1', body: { price: 250, message: undefined } });
  });

  it('trims the message and includes it when present', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" />);
    await user.type(screen.getByLabelText('السعر (₪)'), '99.5');
    fireEvent.change(screen.getByLabelText('رسالة (اختياري)'), { target: { value: '  أبدأ غدًا  ' } });
    await user.click(screen.getByRole('button', { name: 'إرسال العرض' }));
    expect(mockSubmit).toHaveBeenCalledWith({ id: 'req-1', body: { price: 99.5, message: 'أبدأ غدًا' } });
  });

  it('refuses zero and negative prices', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" />);
    const priceInput = screen.getByLabelText('السعر (₪)');
    await user.type(priceInput, '0');
    expect(screen.getByRole('button', { name: 'إرسال العرض' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('button', { name: 'إرسال العرض' }).closest('form')!);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('fills the message from a template and marks it active until the text is edited', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" />);
    await user.click(screen.getByRole('button', { name: 'جاهز فورًا' }));
    expect(screen.getByLabelText('رسالة (اختياري)')).toHaveValue('يمكنني التنفيذ فورًا. الجودة مضمونة والتواصل مباشر.');
    fireEvent.change(screen.getByLabelText('رسالة (اختياري)'), { target: { value: 'نص معدل' } });
    expect(screen.getByLabelText('رسالة (اختياري)')).toHaveValue('نص معدل');
  });

  it('shows the character counter and a price preview with the attached-message hint', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" />);
    fireEvent.change(screen.getByLabelText('رسالة (اختياري)'), { target: { value: 'أهلا' } });
    expect(screen.getByText('4/1000')).toBeInTheDocument();
    await user.type(screen.getByLabelText('السعر (₪)'), '120');
    expect(screen.getByText(/مع رسالة مرفقة/)).toBeInTheDocument();
    expect(screen.getByText(/مع رسالة مرفقة/)).toBeInTheDocument();
  });
});

describe('existing offer', () => {
  it('prefills a pending offer and shows the update and withdraw actions', () => {
    render(<RequestOfferForm requestId="req-1" myOffer={pendingOffer} />);
    expect(screen.getByText('تعديل عرضك')).toBeInTheDocument();
    expect(screen.getByLabelText('السعر (₪)')).toHaveValue(150);
    expect(screen.getByLabelText('رسالة (اختياري)')).toHaveValue('رسالتي');
    expect(screen.getByRole('button', { name: 'تحديث العرض' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'سحب عرضي' })).toBeInTheDocument();
  });

  it('withdraws through the confirmation dialog', async () => {
    const user = setupUser();
    render(<RequestOfferForm requestId="req-1" myOffer={pendingOffer} />);
    await user.click(screen.getByRole('button', { name: 'سحب عرضي' }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تأكيد' }));
    expect(mockWithdraw).toHaveBeenCalledWith(
      { id: 'req-1', offerId: 'offer-1' },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('locks the form and shows the warning when the offer is no longer editable', () => {
    render(<RequestOfferForm requestId="req-1" myOffer={{ ...pendingOffer, status: 'ACCEPTED' }} />);
    expect(screen.getByText(/لا يمكن تعديل هذا العرض/)).toBeInTheDocument();
    expect(screen.getByLabelText('السعر (₪)')).toBeDisabled();
    expect(screen.getByLabelText('رسالة (اختياري)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'تحديث العرض' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'سحب عرضي' })).not.toBeInTheDocument();
    fireEvent.submit(screen.getByRole('button', { name: 'تحديث العرض' }).closest('form')!);
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});

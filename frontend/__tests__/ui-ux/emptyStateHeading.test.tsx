import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EmptyState } from '@/components/shared/feedback/EmptyState';

describe('EmptyState title element', () => {
  it('renders the title as a paragraph by default', () => {
    render(<EmptyState title="لا نتائج" />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('لا نتائج').tagName).toBe('P');
  });

  it('renders an h1 when titleAs is h1', () => {
    render(<EmptyState title="تعذر الفتح" titleAs="h1" />);
    expect(screen.getByRole('heading', { level: 1, name: 'تعذر الفتح' })).toBeTruthy();
  });

  it('renders an h2 when titleAs is h2', () => {
    render(<EmptyState title="قسم" titleAs="h2" />);
    expect(screen.getByRole('heading', { level: 2, name: 'قسم' })).toBeTruthy();
  });

  it('keeps the alert role and description', () => {
    render(<EmptyState title="خطأ" description="حاول لاحقًا" role="alert" />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('حاول لاحقًا')).toBeTruthy();
  });
});

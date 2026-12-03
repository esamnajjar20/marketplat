import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { VoiceMessagePlayer } from '@/components/messages/VoiceMessagePlayer';

describe('VoiceMessagePlayer network usage', () => {
  it('does not request audio metadata until the user chooses to play', () => {
    const view = render(<VoiceMessagePlayer src="https://res.cloudinary.com/example/video/upload/voice.mp3" />);
    const audio = view.container.querySelector('audio');

    expect(audio).toHaveAttribute('preload', 'none');
    expect(audio).not.toHaveAttribute('autoplay');
    expect(screen.getByRole('button', { name: 'تشغيل التسجيل الصوتي' })).toBeEnabled();
    expect(screen.getByRole('slider', { name: 'موضع تشغيل التسجيل الصوتي' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('--:--')).toBeInTheDocument();
  });
});


describe('VoiceMessagePlayer accessibility', () => {
  it('exposes a touch-sized play control and a spoken seek position', () => {
    const view = render(<VoiceMessagePlayer src="https://res.cloudinary.com/example/video/upload/voice.mp3" />);
    const playButton = screen.getByRole('button', { name: 'تشغيل التسجيل الصوتي' });
    const slider = screen.getByRole('slider', { name: 'موضع تشغيل التسجيل الصوتي' });

    expect(playButton.className).toContain('h-11');
    expect(playButton.className).toContain('w-11');
    expect(playButton.className).toContain('focus-visible:ring-2');
    expect(slider).toHaveAttribute('aria-valuetext', 'مدة التسجيل غير متاحة بعد');
    expect(view.container.querySelector('audio')).toHaveAttribute('preload', 'none');
  });
});

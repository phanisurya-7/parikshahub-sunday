interface StatusBannerProps {
  variant: 'info' | 'success' | 'warning' | 'error';
  title?: string;
  message: string;
}

export function StatusBanner({ variant, title, message }: StatusBannerProps) {
  const role = variant === 'error' ? 'alert' : 'status';

  return (
    <div className={`status-banner status-banner-${variant}`} role={role}>
      {title && <strong className="status-banner-title">{title}</strong>}
      <p className="status-banner-message">{message}</p>
    </div>
  );
}

import { ReactNode } from 'react';

interface CardProps {
  title?: string;
  subtitle?: string;
  headerAction?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Card({ title, subtitle, headerAction, children, className = '' }: CardProps) {
  return (
    <section className={`ui-card ${className}`.trim()}>
      {(title || subtitle || headerAction) && (
        <header className="ui-card-header">
          <div>
            {title && <h2 className="ui-card-title">{title}</h2>}
            {subtitle && <p className="ui-card-subtitle">{subtitle}</p>}
          </div>
          {headerAction && <div className="ui-card-action">{headerAction}</div>}
        </header>
      )}
      <div className="ui-card-body">{children}</div>
    </section>
  );
}

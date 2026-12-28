import { createContext, useContext } from 'react';
import type { ReactNode, MouseEvent, HTMLAttributes, Ref } from 'react';

type CardDensity = 'normal' | 'dense';

const CardDensityContext = createContext<CardDensity>('normal');

export function CardDensityProvider({ density, children }: { density: CardDensity; children: ReactNode }) {
  return <CardDensityContext.Provider value={density}>{children}</CardDensityContext.Provider>;
}

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
  onClick?: (e: MouseEvent) => void;
}

interface CardSectionProps {
  children: ReactNode;
  className?: string;
  dense?: boolean;
}

export function Card({ children, className = '', onClick, ...rest }: CardProps) {
  return (
    <div
      className={`bg-bambu-dark-secondary rounded-xl border border-bambu-dark-tertiary card-shadow ${onClick ? 'cursor-pointer' : ''} ${className}`}
      onClick={onClick}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({ children, className = '', dense }: CardSectionProps) {
  const ctxDense = useContext(CardDensityContext) === 'dense';
  const isDense = dense ?? ctxDense;
  const padding = isDense ? 'px-4 py-2.5' : 'px-6 py-4';
  return (
    <div className={`app-card-header ${padding} border-b border-bambu-dark-tertiary ${className}`}>
      {children}
    </div>
  );
}

export function CardContent({ children, className = '', dense }: CardSectionProps) {
  const ctxDense = useContext(CardDensityContext) === 'dense';
  const isDense = dense ?? ctxDense;
  const padding = isDense ? 'p-4' : 'p-6';
  return <div className={`app-card-content ${padding} ${className}`}>{children}</div>;
}

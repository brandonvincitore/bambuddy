import { TrendingUp, TrendingDown, Minus } from 'lucide-react';

export function TrendIcon({ trend }: { trend: 'up' | 'down' | 'stable' }) {
  if (trend === 'up') return <TrendingUp className="w-4 h-4 text-red-600 dark:text-red-400" />;
  if (trend === 'down') return <TrendingDown className="w-4 h-4 text-green-600 dark:text-green-400" />;
  return <Minus className="w-4 h-4 text-gray-400 dark:text-bambu-gray" />;
}

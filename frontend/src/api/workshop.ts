import type { PreparedPrint } from './client';

export interface MakeRequest {
  id: string;
  event_id: string;
  printer_id: number;
  prompt: string;
  source_url: string | null;
  status: 'waiting' | 'sent' | 'working' | 'question' | 'ready' | 'failed' | 'cancelled';
  progress: string | null;
  question: string | null;
  answers: { question: string; answer: string }[];
  environment_id: string | null;
  thread_id: string | null;
  created_at: string;
  updated_at: string;
  prepared_id: string | null;
}

export interface AttemptFeedback {
  rating: 'great' | 'issues' | 'redesign';
  notes: string;
  updated_at: string;
}

export interface PrintAttempt {
  id: string;
  status: string;
  archive_id: number | null;
  queue_id: number | null;
  created_at: string;
  settings: Record<string, unknown>;
  grams: number | null;
  seconds: number | null;
  failure: string | null;
  photos: string[];
  feedback: AttemptFeedback | null;
}

export interface WorkshopModel extends PreparedPrint {
  state: 'ready' | 'submitted' | 'dismissed' | 'superseded';
  source_files: string[];
  alternatives: string[];
  question: string | null;
  request_id: string | null;
  attempts: PrintAttempt[];
}

export type RequestAction = { action: 'reply'; answer: string } | { action: 'retry' | 'cancel' };
export const workshopPageSize = 100;

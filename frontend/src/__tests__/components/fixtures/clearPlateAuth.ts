import { http, HttpResponse } from 'msw';
import { setAuthToken } from '../../../api/client';
import { server } from '../../mocks/server';

// A signed-in user who may do everything here except confirm a cleared plate.
export function signInWithoutClearPlate(permissions: string[]) {
  setAuthToken('test-token', 'session');
  server.use(
    http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
    http.get('*/api/v1/auth/me', () =>
      HttpResponse.json({ id: 7, username: 'helper', is_admin: false, permissions }),
    ),
  );
}

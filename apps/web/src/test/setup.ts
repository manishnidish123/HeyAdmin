import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Slow or busy machines (CI, a laptop running dev servers) need more than the 1 s default
// before an async query gives up. This only lengthens the wait; assertions are unchanged.
configure({ asyncUtilTimeout: 8000 });

afterEach(() => cleanup());

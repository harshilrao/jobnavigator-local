import { Storage } from 'happy-dom';
import { vi } from 'vitest';

// Give the browser tests their own storage even when Node exposes Web Storage.
vi.stubGlobal('localStorage', new Storage());

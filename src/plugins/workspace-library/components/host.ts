import { createContext } from 'react';
import type { Context } from 'cordis';
export const Host = createContext<Context | null>(null);

import {createContext} from 'react';
import type {ApiAgent} from '../../types/api';

/** Presentation identity returned by the authorized native guest, never a grant. */
export const CustomerHostAgentContext=createContext<ApiAgent|null>(null);

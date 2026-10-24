import {createContext} from 'react';
import type {ApiAgent} from '../../types/api';

/** Presentation identity returned by a qualified private native runtime, never a grant. */
export const NativeRuntimeAgentContext=createContext<ApiAgent|null>(null);
export const CustomerHostAgentContext=NativeRuntimeAgentContext;

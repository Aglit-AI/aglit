// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Runs before any core Worker module is evaluated (see worker-entry.ts).
import { registerHostedEdition } from '../../edition/index.js';

registerHostedEdition();

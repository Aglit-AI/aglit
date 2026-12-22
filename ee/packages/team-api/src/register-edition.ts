// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Registers the hosted team edition. It must be the first import of the entry point:
// the core Worker reads the extension while it loads.
import { registerHostedEdition } from '../../edition/index.js';
import { publicApiTeamExtension } from './extension';

registerHostedEdition({ publicApi: publicApiTeamExtension });

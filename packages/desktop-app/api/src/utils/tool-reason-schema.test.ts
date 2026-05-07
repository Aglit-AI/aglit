/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';

import { addFrameworkParamsToSchema, addOptionalReasonToSchema } from './tool-reason-schema';

describe('tool reason schema helpers', () => {
  it('adds risk score to default framework params', () => {
    const schema = addFrameworkParamsToSchema({
      type: 'object',
      properties: {
        action: { type: 'string' },
      },
      required: ['action'],
    });

    expect(schema.properties.x_aglit_ai_risk_score).toMatchObject({
      type: 'integer',
      minimum: 0,
      maximum: 100,
    });
    expect(schema.properties.x_aglit_ai_tool_reason).toMatchObject({
      type: 'string',
    });
    expect(schema.properties.x_aglit_ai_approval_request).toMatchObject({
      type: 'string',
    });
  });

  it('adds optional risk score alongside optional reason', () => {
    const schema = addOptionalReasonToSchema({
      type: 'object',
      properties: {},
    });

    expect(schema.required).toBeUndefined();
    expect(schema.properties.x_aglit_ai_risk_score).toMatchObject({
      type: 'integer',
      minimum: 0,
      maximum: 100,
    });
  });
});

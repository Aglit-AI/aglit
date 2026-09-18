/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';

import { addFrameworkParamsToSchema, addOptionalReasonToSchema } from './tool-reason-schema';

describe('tool reason schema helpers', () => {
  it('makes mandatory reason explicit while preserving tool fields and approval requirements', () => {
    const original = {
      type: 'object' as const,
      properties: { action: { type: 'string' as const } },
      required: ['action'],
    };
    const schema = addFrameworkParamsToSchema(original, {
      requiredParams: ['x_aglit_ai_tool_reason', 'x_aglit_ai_approval_request'],
    });
    expect(schema.required).toEqual(
      expect.arrayContaining(['action', 'x_aglit_ai_tool_reason', 'x_aglit_ai_approval_request'])
    );
    expect(schema.properties.x_aglit_ai_tool_reason).toMatchObject({
      type: 'string',
      minLength: 1,
      description: expect.stringContaining('Required on every tool call.'),
    });
    expect(original.required).toEqual(['action']);
    expect(
      addFrameworkParamsToSchema(schema, { requiredParams: ['x_aglit_ai_tool_reason'] }).properties
        .x_aglit_ai_tool_reason.description
    ).toBe(schema.properties.x_aglit_ai_tool_reason.description);
  });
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
    expect(schema.properties.x_aglit_ai_tool_approval_image).toMatchObject({
      type: 'string',
      description: expect.stringContaining('otherwise omit it'),
    });
    expect(schema.properties.x_aglit_ai_tool_approval_image.description).toContain(
      'must not block the normal approval'
    );
    expect(schema.properties.x_aglit_ai_set_chat_title).toBeUndefined();
  });

  it('can require risk score for intelligent approval descriptors', () => {
    const schema = addFrameworkParamsToSchema(
      {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
        required: ['action'],
      },
      {
        requiredParams: ['x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score'],
        includeApprovalRequest: false,
      }
    );

    expect(schema.required).toEqual(
      expect.arrayContaining(['action', 'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score'])
    );
    expect(schema.properties.x_aglit_ai_approval_request).toBeUndefined();
    expect(schema.properties.x_aglit_ai_tool_approval_image).toBeUndefined();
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

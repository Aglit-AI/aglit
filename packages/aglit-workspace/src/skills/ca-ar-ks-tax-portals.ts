/** Input and result semantics observed on the other three demo tax portals. */
export const CA_AR_KS_TAX_PORTALS_SKILL = {
  id: 'demo_ca_ar_ks_tax_portals',
  name: 'California Arkansas Kansas tax lookups',
  description:
    'Use observed input masks and result semantics on the CA, AR, and KS public tax portals.',
  kind: 'general',
  tags: ['california', 'CA', 'arkansas', 'AR', 'kansas', 'KS', 'sales-tax', 'permit'],
  content: [
    'California CDTFA Sellers Permit lookup: the form expects nine digits and displays three digits, a dash, then six. Preserve leading zeroes. Assert the displayed masked value before submission. A sample containing letters is a format case; stripping a prefix must be documented as normalization, not validation of the original string.',
    'Arkansas ATAP: select the document type first and inspect the resulting input. Sales & Use Permit fields can append a separator after eight digits; assert the observed display. For Streamline Sales Tax IDs, inspect how the form handles the S prefix and compare the full identifier echoed by the result. A partial permit may not identify a location; do not equate NOT FOUND with proof the business is unlicensed.',
    'Kansas KDOR registration-number check: submit through the form’s Search control. Advancing to the exemption-certificate page proves only acceptance by that entry gate, not license validity. Capture the submitted value and resulting page when the result does not repeat the ID; do not complete certificate attestations just to force a stronger conclusion.',
    'For each site, prove the first input with live state, then reuse its owned tab and stable controls for the remaining inputs. Capture the actual response and screenshot per original ID.',
  ].join('\n\n'),
  actions: [
    {
      id: 'lookup_tax_id',
      name: 'Lookup tax ID',
      description: 'Check a CA, AR, or KS sample with its observed form semantics',
      content:
        'Select the correct lookup type, preserve original and displayed IDs, submit once, and capture only the result the portal actually shows.',
      tags: ['lookup', 'input-mask', 'evidence'],
    },
  ],
} as const;

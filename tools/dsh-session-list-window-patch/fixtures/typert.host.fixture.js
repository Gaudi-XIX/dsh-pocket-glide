import { z } from 'zod';

const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value ??= z.object({
  'cursor': z.string().readonly().optional(),
}))
let _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value;

const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema$value ??= z.strictObject({
  'cursor': z.string().readonly().optional(),
}))
let _deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema$value;

const defs = {
  loose: {
    schema: {
            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":true},
    },
  },
  strict: {
    schema: {
            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":false},
    },
  },
};

export { defs };

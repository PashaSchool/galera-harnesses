import { z } from 'zod';

/** zod adds a service field $schema that Claude Code does not accept, so we remove it. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(schema);
  return jsonSchema;
}
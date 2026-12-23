/**
 * Minimal JSON-Schema validator covering the subset used by tool
 * declarations: type, enum, required, properties, additionalProperties,
 * items, min/max length, min/max value, min/max items. Returns an error
 * string or null when valid.
 */
export function validateArgs(schema, value, at = '$') {
  if (!schema || typeof schema !== 'object') return null;

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches = types.some((type) => matchesType(type, value));
    if (!matches) return `${at}: expected ${types.join(' | ')}`;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `${at}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`;
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      return `${at}: shorter than ${schema.minLength} characters`;
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return `${at}: longer than ${schema.maxLength} characters`;
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `${at}: must be >= ${schema.minimum}`;
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return `${at}: must be <= ${schema.maximum}`;
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return `${at}: needs at least ${schema.minItems} items`;
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return `${at}: allows at most ${schema.maxItems} items`;
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const error = validateArgs(schema.items, value[i], `${at}[${i}]`);
        if (error) return error;
      }
    }
  }

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const required of schema.required ?? []) {
      if (!(required in value)) return `${at}: missing required property "${required}"`;
    }
    const properties = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) return `${at}: unexpected property "${key}"`;
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value) {
        const error = validateArgs(propertySchema, value[key], `${at}.${key}`);
        if (error) return error;
      }
    }
  }

  return null;
}

function matchesType(type, value) {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

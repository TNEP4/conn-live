// The action registry's argument check (JSON Schema, the subset the registry uses). Its own module so the room block's
// parser (directives.mjs) can check a field against an action's schema before anything is played (S18 review P2).
import { isObj } from './config.mjs';

export function check(schema, v, at = 'args') {
  const e = [];
  const t = schema.type;
  if (t === 'object') {
    if (!isObj(v)) return [`${at} must be an object`];
    for (const r of schema.required || []) if (v[r] === undefined) e.push(`${at}.${r} is required`);
    for (const [k, val] of Object.entries(v)) {
      const s = schema.properties?.[k];
      if (!s) { if (schema.additionalProperties === false) e.push(`${at}.${k} is not a known field`); continue; }
      if (val !== undefined) e.push(...check(s, val, `${at}.${k}`));
    }
    return e;
  }
  if (t === 'array') {
    if (!Array.isArray(v)) return [`${at} must be an array`];
    if (schema.minItems && v.length < schema.minItems) e.push(`${at} needs at least ${schema.minItems} items`);
    if (schema.maxItems && v.length > schema.maxItems) e.push(`${at} takes at most ${schema.maxItems} items`);
    v.forEach((x, i) => e.push(...check(schema.items || {}, x, `${at}[${i}]`)));
    return e;
  }
  if (t === 'string') {
    if (typeof v !== 'string') return [`${at} must be a string`];
    if (schema.enum && !schema.enum.includes(v)) e.push(`${at} must be one of ${schema.enum.join(', ')}`);
    if ((schema.minLength ?? 0) > v.trim().length) e.push(`${at} must not be empty`);
    if (schema.maxLength && v.length > schema.maxLength) e.push(`${at} is too long (max ${schema.maxLength})`);
    return e;
  }
  if (t === 'integer' || t === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || (t === 'integer' && !Number.isInteger(v))) return [`${at} must be ${t === 'integer' ? 'an integer' : 'a number'}`];
    if (schema.minimum !== undefined && v < schema.minimum) e.push(`${at} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && v > schema.maximum) e.push(`${at} must be <= ${schema.maximum}`);
    return e;
  }
  if (t === 'boolean' && typeof v !== 'boolean') return [`${at} must be true or false`];
  if (t === 'null') return v === null ? [] : [`${at} must be null`];
  if (Array.isArray(t) && !t.some((x) => check({ ...schema, type: x }, v, at).length === 0)) return [`${at} must be ${t.join(' or ')}`];
  return e;
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const assertAllowedQuery = (query, allowedFields) => {
  const allowed = new Set(allowedFields);
  if (Object.keys(query).some((field) => !allowed.has(field))) {
    throw Object.assign(new Error('Unsupported query parameter'), { status: 400 });
  }
};

export const parsePagination = (query) => {
  const pageValue = query.page || '1';
  const limitValue = query.limit || '100';
  if (!/^[1-9]\d*$/.test(String(pageValue)) || !/^[1-9]\d*$/.test(String(limitValue))) {
    throw Object.assign(new Error('Page and limit must be positive integers'), { status: 400 });
  }
  const page = Number(pageValue);
  const limit = Number(limitValue);
  if (page > 100000 || limit > 100) {
    throw Object.assign(new Error('Pagination is outside the supported range'), { status: 400 });
  }
  return { page, limit, skip: (page - 1) * limit };
};

export const parseSearch = (value) => {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.trim().length > 100) {
    throw Object.assign(new Error('Search must be 100 characters or fewer'), { status: 400 });
  }
  return value.trim() ? new RegExp(escapeRegex(value.trim()), 'i') : null;
};

export const parseSort = (query, allowedFields, defaultField) => {
  const field = query.sortBy || defaultField;
  const order = query.order || 'asc';
  if (!allowedFields.includes(field) || !['asc', 'desc'].includes(order)) {
    throw Object.assign(new Error('Unsupported sort field or order'), { status: 400 });
  }
  return { [field]: order === 'desc' ? -1 : 1, _id: 1 };
};

export const parseDate = (value, name) => {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 40) {
    throw Object.assign(new Error(`${name} must be a valid date`), { status: 400 });
  }
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) {
    throw Object.assign(new Error(`${name} must be a valid date`), { status: 400 });
  }
  return date;
};

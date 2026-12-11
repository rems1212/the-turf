export const isValidPassword = (password) => typeof password === 'string'
  && password.length >= 4
  && password.length <= 12
  && /[\p{L}\p{N}]/u.test(password);
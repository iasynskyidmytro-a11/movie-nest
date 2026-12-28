import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}


/**
 * A domain the way DNS and the mail server get it: lower case, an
 * international one as `xn--...`. One domain has many spellings (its own
 * script, `xn--`, full-width letters, invisible characters) and one ASCII form.
 * What is no host name comes back in lower case.
 */
export function asciiDomain(domain: string): string {
  const lower = domain.toLowerCase();
  // Around these characters `URL` would read only a part of the text as the host.
  if (/^\p{ASCII}*$/u.test(domain) || /[\s/\\?#@:%[\]]/.test(domain)) return lower;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return lower;
  }
}

export function normalizeEmail(raw: string): string {
  const email = raw.trim();
  const at = email.lastIndexOf("@");
  if (at < 0) return email.toLowerCase();

  const local  = email.slice(0, at).toLowerCase();
  const domain = asciiDomain(email.slice(at + 1));
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const cleanedLocal = local.split("+")[0].replace(/\./g, "");
    // "+tag@..." has no name in front of the tag: folded, all of them would be one account.
    if (cleanedLocal) return `${cleanedLocal}@gmail.com`;
  }
  return `${local}@${domain}`;
}
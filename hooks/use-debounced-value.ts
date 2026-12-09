import { useEffect, useState } from 'react';

// Returns `value` once it has stopped changing for `delayMs` (trailing edge),
// so heavy work (filtering, requests) runs once typing pauses while the input
// itself still updates on every keystroke.
export function useDebouncedValue<T>(value: T, delayMs: number): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const id = setTimeout(() => setDebounced(value), delayMs);
        return () => clearTimeout(id);
    }, [value, delayMs]);
    return debounced;
}

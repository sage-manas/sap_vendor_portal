'use client';

import { createContext } from 'react';

// The active navigation item's icon, provided by AppShell. PageHeader draws it
// beside the title when a page passes no icon of its own, so every page on
// every surface carries the design's round icon tile without each page
// repeating the icon its nav item already has.
export const PageIconContext = createContext(null);

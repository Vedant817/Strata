/// <reference types="astro/client" />

import type { Identity } from './lib/repo/auth';
import type { PostWithBody } from './lib/repo/posts';

declare global {
  namespace App {
    interface Locals {
      identity?: Identity;
      post?: PostWithBody;
    }
  }
}

export {};

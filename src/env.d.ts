/// <reference types="astro/client" />

import type { Identity } from './lib/repo/auth';
import type { ArticleDocument } from './lib/repo/article-read';
import type { PostWithBody } from './lib/repo/posts';

declare global {
  namespace App {
    interface Locals {
      identity?: Identity;
      post?: PostWithBody;
      /** Set for an article HTML request after the reader is allowed to see it. */
      article?: ArticleDocument;
    }
  }
}

export {};

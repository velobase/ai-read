import { FictionShelf } from '@/components/fiction/shelf';
import { LibraryShell } from '@/components/library/library-ui';

export default function Page() {
  return (
    <LibraryShell>
      <FictionShelf />
    </LibraryShell>
  );
}

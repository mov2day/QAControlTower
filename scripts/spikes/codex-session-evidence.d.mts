export function findSessionFile(home: string, id: string): string | null
export function findChildSessions(
  home: string,
  parentId: string,
): Array<{ id: string; role: string | null; file: string }>

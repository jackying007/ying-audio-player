import { useLocation, useNavigate } from '@tanstack/react-router'
import { SidebarMenuSubButton, SidebarMenuSubItem } from '@/components/ui/sidebar'
import type { LocalAudioFolder } from '@/lib/local-audio'

export function LocalFolderItem({
  folder,
  onNavigate
}: {
  folder: LocalAudioFolder
  onNavigate: ReturnType<typeof useNavigate>
}) {
  const pathname = useLocation({ select: location => location.pathname })

  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        className="cursor-pointer flex items-center pl-2 pr-1 py-4"
        isActive={pathname === `/local/${folder.id}`}
        onClick={() => void onNavigate({ to: '/local/$folderId', params: { folderId: String(folder.id) } })}
      >
        <span className="mr-auto">{folder.name}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )
}

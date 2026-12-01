import { ArrowUpRight, CalendarClock, Download, Heart } from 'lucide-react'
import { Link } from 'react-router-dom'
import { segment } from '../lib/api'
import { usePreferences, valueLabel } from '../lib/localize'
import type { Project } from '../lib/types'
import { ProjectIcon } from './ui'

export function ProjectList({ projects, view = 'list' }: { projects: Project[]; view?: 'grid' | 'list' }) {
  const { t, date, number } = usePreferences()
  return <ul className={`project-list project-list-${view}`}>{projects.map((project) => (
    <li key={project.id} className="project-row">
      <Link className="project-main" to={`/mods/${segment(project.id)}`}>
        <ProjectIcon media={project.icon} />
        <div className="project-copy">
          <div className="project-title"><span>{project.name}</span><ArrowUpRight size={15} className="project-arrow" aria-hidden="true" /></div>
          {project.authors?.length > 0 && <div className="project-by">{project.authors.map((author) => author.name).join(', ')}</div>}
          {project.summary && <p>{project.summary}</p>}
          <ul className="project-tags" aria-label={t('Resource labels', '资源标签')}>
            {project.type && <li>{valueLabel(t, project.type)}</li>}
            {project.tags?.slice(0, 3).map((tag) => <li key={tag}>{tag}</li>)}
          </ul>
        </div>
      </Link>
      <ul className="project-metrics" aria-label={t('Project activity', '项目活动')}>
        {typeof project.downloadRequests === 'number' && <li><Download size={15} /><span>{number(project.downloadRequests)}</span><span className="sr-only"> {t('download link requests', '次下载链接请求')}</span></li>}
        {typeof project.favoriteCount === 'number' && <li><Heart size={15} /><span>{number(project.favoriteCount)}</span><span className="sr-only"> {t('favorites', '次收藏')}</span></li>}
        {project.updatedAt && <li className="project-date"><CalendarClock size={15} /><time dateTime={project.updatedAt}>{date(project.updatedAt)}</time></li>}
      </ul>
    </li>
  ))}</ul>
}

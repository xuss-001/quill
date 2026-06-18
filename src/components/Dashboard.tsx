'use client'

import { trpc } from '@/app/_trpc/client'
import UploadButton from './UploadButton'
import {
  Ghost,
  Loader2,
  MessageSquare,
  Plus,
  Trash,
} from 'lucide-react'
import Skeleton from 'react-loading-skeleton'
import Link from 'next/link'
import { format } from 'date-fns'
import { Button } from './ui/button'
import { useState, useEffect, useRef } from 'react'
import { getUserSubscriptionPlan } from '@/lib/stripe'

interface PageProps {
  subscriptionPlan: Awaited<ReturnType<typeof getUserSubscriptionPlan>>
}

const Dashboard = ({subscriptionPlan}: PageProps) => {
  const [currentlyDeletingFile, setCurrentlyDeletingFile] =
    useState<string | null>(null)

  // #region debug-point A:click-tracking
  useEffect(() => {
    const DEBUG_URL = 'http://127.0.0.1:7777/event'
    const SESSION_ID = 'delete-button-navigation-bug'

    const sendLog = (hypothesisId: string, msg: string, data: any = {}) => {
      fetch(DEBUG_URL, {
        method: 'POST',
        body: JSON.stringify({
          sessionId: SESSION_ID,
          runId: 'pre-fix',
          hypothesisId,
          location: 'Dashboard.tsx',
          msg: `[DEBUG] ${msg}`,
          data,
          ts: Date.now()
        })
      }).catch(() => {})
    }

    const handleCaptureClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      const path = e.composedPath()
      const tagNames = path.map(el => {
        const htmlEl = el as HTMLElement
        let info = htmlEl.tagName || ''
        if (htmlEl.id) info += `#${htmlEl.id}`
        if (htmlEl.className && typeof htmlEl.className === 'string') {
          const classes = htmlEl.className.split(' ').slice(0, 3).join('.')
          if (classes) info += `.${classes}`
        }
        return info
      }).filter(Boolean)
      
      const deleteBtn = target.closest('button[variant="destructive"]') || 
                       target.closest('button')?.querySelector('svg')?.closest('button')
      
      const linkEl = target.closest('a')
      const liEl = target.closest('li')
      
      let linkRect = null
      let btnRect = null
      let targetRect = null
      
      if (liEl) {
        const liLink = liEl.querySelector('a')
        const liBtn = liEl.querySelector('button')
        if (liLink) {
          const r = liLink.getBoundingClientRect()
          linkRect = { x: r.x, y: r.y, w: r.width, h: r.height }
        }
        if (liBtn) {
          const r = liBtn.getBoundingClientRect()
          btnRect = { x: r.x, y: r.y, w: r.width, h: r.height }
        }
      }
      
      const tRect = target.getBoundingClientRect?.()
      if (tRect) {
        targetRect = { x: tRect.x, y: tRect.y, w: tRect.width, h: tRect.height }
      }
      
      const clickX = e.clientX
      const clickY = e.clientY
      
      let hitLink = false
      let hitBtn = false
      if (liEl) {
        const liLink = liEl.querySelector('a')
        const liBtn = liEl.querySelector('button')
        if (liLink) {
          const r = liLink.getBoundingClientRect()
          hitLink = clickX >= r.left && clickX <= r.right && clickY >= r.top && clickY <= r.bottom
        }
        if (liBtn) {
          const r = liBtn.getBoundingClientRect()
          hitBtn = clickX >= r.left && clickX <= r.right && clickY >= r.top && clickY <= r.bottom
        }
      }
      
      sendLog('A', 'document capture click', {
        phase: 'capture',
        targetTag: target.tagName,
        targetClass: typeof target.className === 'string' ? target.className : '',
        targetText: target.textContent?.slice(0, 50) || '',
        path: tagNames,
        closestButton: !!deleteBtn,
        closestLinkHref: linkEl?.getAttribute('href') || null,
        clickPosition: { x: clickX, y: clickY },
        targetRect,
        linkRect,
        btnRect,
        clickHitsLink: hitLink,
        clickHitsButton: hitBtn,
        eventType: e.type
      })
    }

    const handleBubbleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      const linkEl = target.closest('a')
      
      sendLog('A', 'document bubble click', {
        phase: 'bubble',
        targetTag: target.tagName,
        closestLinkHref: linkEl?.getAttribute('href') || null,
        eventType: e.type,
        defaultPrevented: e.defaultPrevented
      })
    }

    document.addEventListener('click', handleCaptureClick, true)
    document.addEventListener('click', handleBubbleClick, false)

    return () => {
      document.removeEventListener('click', handleCaptureClick, true)
      document.removeEventListener('click', handleBubbleClick, false)
    }
  }, [])
  // #endregion

  const utils = trpc.useContext()

  const { data: files, isLoading } =
    trpc.getUserFiles.useQuery()

  const { mutate: deleteFile } =
    trpc.deleteFile.useMutation({
      onSuccess: () => {
        utils.getUserFiles.invalidate()
      },
      onMutate({ id }) {
        setCurrentlyDeletingFile(id)
      },
      onSettled() {
        setCurrentlyDeletingFile(null)
      },
    })

  return (
    <main className='mx-auto max-w-7xl md:p-10'>
      <div className='mt-8 flex flex-col items-start justify-between gap-4 border-b border-gray-200 pb-5 sm:flex-row sm:items-center sm:gap-0'>
        <h1 className='mb-3 font-bold text-5xl text-gray-900'>
          My Files
        </h1>

        <UploadButton isSubscribed={subscriptionPlan.isSubscribed} />
      </div>

      {/* display all user files */}
      {files && files?.length !== 0 ? (
        <ul className='mt-8 grid grid-cols-1 gap-6 divide-y divide-zinc-200 md:grid-cols-2 lg:grid-cols-3'>
          {files
            .sort(
              (a, b) =>
                new Date(b.createdAt).getTime() -
                new Date(a.createdAt).getTime()
            )
            .map((file) => (
              <li
                key={file.id}
                className='col-span-1 divide-y divide-gray-200 rounded-lg bg-white shadow transition hover:shadow-lg'>
                <Link
                  href={`/dashboard/${file.id}`}
                  className='flex flex-col gap-2'>
                  <div className='pt-6 px-6 flex w-full items-center justify-between space-x-6'>
                    <div className='h-10 w-10 flex-shrink-0 rounded-full bg-gradient-to-r from-cyan-500 to-blue-500' />
                    <div className='flex-1 truncate'>
                      <div className='flex items-center space-x-3'>
                        <h3 className='truncate text-lg font-medium text-zinc-900'>
                          {file.name}
                        </h3>
                      </div>
                    </div>
                  </div>
                </Link>

                <div className='relative z-10 px-6 mt-4 grid grid-cols-3 place-items-center py-2 gap-6 text-xs text-zinc-500'>
                  <div className='flex items-center gap-2'>
                    <Plus className='h-4 w-4' />
                    {format(
                      new Date(file.createdAt),
                      'MMM yyyy'
                    )}
                  </div>

                  <div className='flex items-center gap-2'>
                    <MessageSquare className='h-4 w-4' />
                    mocked
                  </div>

                  <Button
                    onClick={(e) => {
                      // #region debug-point B:delete-button-click
                      fetch('http://127.0.0.1:7777/event', {
                        method: 'POST',
                        body: JSON.stringify({
                          sessionId: 'delete-button-navigation-bug',
                          runId: 'pre-fix',
                          hypothesisId: 'B',
                          location: 'Dashboard.tsx:delete-button',
                          msg: '[DEBUG] Delete button clicked',
                          data: {
                            fileId: file.id,
                            targetTag: (e.target as HTMLElement).tagName,
                            currentTargetTag: (e.currentTarget as HTMLElement).tagName,
                            eventPhase: e.eventPhase,
                            bubbles: e.bubbles,
                            cancelable: e.cancelable,
                            defaultPreventedBefore: e.defaultPrevented
                          },
                          ts: Date.now()
                        })
                      }).catch(() => {})
                      // #endregion
                      e.stopPropagation()
                      e.preventDefault()
                      deleteFile({ id: file.id })
                    }}
                    size='sm'
                    className='w-full'
                    variant='destructive'
                    type='button'>
                    {currentlyDeletingFile === file.id ? (
                      <Loader2 className='h-4 w-4 animate-spin' />
                    ) : (
                      <Trash className='h-4 w-4' />
                    )}
                  </Button>
                </div>
              </li>
            ))}
        </ul>
      ) : isLoading ? (
        <Skeleton height={100} className='my-2' count={3} />
      ) : (
        <div className='mt-16 flex flex-col items-center gap-2'>
          <Ghost className='h-8 w-8 text-zinc-800' />
          <h3 className='font-semibold text-xl'>
            Pretty empty around here
          </h3>
          <p>Let&apos;s upload your first PDF.</p>
        </div>
      )}
    </main>
  )
}

export default Dashboard

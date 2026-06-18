import {
  ReactNode,
  createContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useToast } from '../ui/use-toast'
import { useMutation } from '@tanstack/react-query'
import { trpc } from '@/app/_trpc/client'
import { INFINITE_QUERY_LIMIT } from '@/config/infinite-query'

type StreamResponse = {
  addMessage: () => void
  message: string
  handleInputChange: (
    event: React.ChangeEvent<HTMLTextAreaElement>
  ) => void
  isLoading: boolean
}

export const ChatContext = createContext<StreamResponse>({
  addMessage: () => {},
  message: '',
  handleInputChange: () => {},
  isLoading: false,
})

interface Props {
  fileId: string
  children: ReactNode
}

export const ChatContextProvider = ({
  fileId,
  children,
}: Props) => {
  const [message, setMessage] = useState<string>('')
  const [isLoading, setIsLoading] = useState<boolean>(false)

  const utils = trpc.useContext()

  const { toast } = useToast()

  const backupMessage = useRef('')
  const isMounted = useRef(true)
  const abortControllerRef = useRef<AbortController | null>(null)
  const streamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null)

  useEffect(() => {
    isMounted.current = true

    return () => {
      isMounted.current = false

      streamReaderRef.current?.cancel().catch(() => {})
      abortControllerRef.current?.abort()

      setIsLoading(false)
    }
  }, [])

  const { mutate: sendMessage } = useMutation({
    mutationFn: async ({
      message,
    }: {
      message: string
    }) => {
      const controller = new AbortController()
      abortControllerRef.current = controller

      const response = await fetch('/api/message', {
        method: 'POST',
        body: JSON.stringify({
          fileId,
          message,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        throw new Error('Failed to send message')
      }

      return response.body
    },
    onMutate: async ({ message }) => {
      backupMessage.current = message
      setMessage('')

      await utils.getFileMessages.cancel()

      const previousMessages =
        utils.getFileMessages.getInfiniteData()

      utils.getFileMessages.setInfiniteData(
        { fileId, limit: INFINITE_QUERY_LIMIT },
        (old) => {
          if (!old) {
            return {
              pages: [],
              pageParams: [],
            }
          }

          let newPages = [...old.pages]

          let latestPage = newPages[0]!

          latestPage.messages = [
            {
              createdAt: new Date().toISOString(),
              id: crypto.randomUUID(),
              text: message,
              isUserMessage: true,
            },
            ...latestPage.messages,
          ]

          newPages[0] = latestPage

          return {
            ...old,
            pages: newPages,
          }
        }
      )

      setIsLoading(true)

      return {
        previousMessages:
          previousMessages?.pages.flatMap(
            (page) => page.messages
          ) ?? [],
      }
    },
    onSuccess: async (stream) => {
      if (!stream) {
        if (isMounted.current) {
          setIsLoading(false)
          toast({
            title: 'There was a problem sending this message',
            description:
              'Please refresh this page and try again',
            variant: 'destructive',
          })
        }
        return
      }

      const reader = stream.getReader()
      streamReaderRef.current = reader
      const decoder = new TextDecoder()
      let done = false

      let accResponse = ''

      try {
        while (!done) {
          const { value, done: doneReading } =
            await reader.read()

          if (!isMounted.current) {
            await reader.cancel().catch(() => {})
            return
          }

          done = doneReading
          const chunkValue = decoder.decode(value)

          accResponse += chunkValue

          utils.getFileMessages.setInfiniteData(
            { fileId, limit: INFINITE_QUERY_LIMIT },
            (old) => {
              if (!old) return { pages: [], pageParams: [] }

              let isAiResponseCreated = old.pages.some(
                (page) =>
                  page.messages.some(
                    (message) => message.id === 'ai-response'
                  )
              )

              let updatedPages = old.pages.map((page) => {
                if (page === old.pages[0]) {
                  let updatedMessages

                  if (!isAiResponseCreated) {
                    updatedMessages = [
                      {
                        createdAt: new Date().toISOString(),
                        id: 'ai-response',
                        text: accResponse,
                        isUserMessage: false,
                      },
                      ...page.messages,
                    ]
                  } else {
                    updatedMessages = page.messages.map(
                      (message) => {
                        if (message.id === 'ai-response') {
                          return {
                            ...message,
                            text: accResponse,
                          }
                        }
                        return message
                      }
                    )
                  }

                  return {
                    ...page,
                    messages: updatedMessages,
                  }
                }

                return page
              })

              return { ...old, pages: updatedPages }
            }
          )
        }
      } catch (error) {
        if (!isMounted.current) return

        if ((error as Error).name === 'AbortError') {
          return
        }
        throw error
      } finally {
        streamReaderRef.current = null
        if (isMounted.current) {
          setIsLoading(false)
        }
      }
    },

    onError: (_, __, context) => {
      if (!isMounted.current) return

      if ((_ as Error).name === 'AbortError') {
        return
      }

      setMessage(backupMessage.current)
      utils.getFileMessages.setData(
        { fileId },
        { messages: context?.previousMessages ?? [] }
      )
    },
    onSettled: async () => {
      if (!isMounted.current) return

      setIsLoading(false)

      await utils.getFileMessages.invalidate({ fileId })
    },
  })

  const handleInputChange = (
    e: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    setMessage(e.target.value)
  }

  const addMessage = () => {
    if (isLoading) return
    sendMessage({ message })
  }

  return (
    <ChatContext.Provider
      value={{
        addMessage,
        message,
        handleInputChange,
        isLoading,
      }}>
      {children}
    </ChatContext.Provider>
  )
}

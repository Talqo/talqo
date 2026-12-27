import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog"
import { Button } from "@talqo/ui/components/button"
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@talqo/ui/components/dialog"
import { Input } from "@talqo/ui/components/input"
import { Label } from "@talqo/ui/components/label"
import { type ReactNode, useId, useState } from "react"

type TypeToConfirm = {
	value: string
	label: string
	placeholder?: string
}

type ConfirmDialogProps = {
	open: boolean
	onOpenChange: (open: boolean) => void
	title: ReactNode
	description?: ReactNode
	children?: ReactNode
	confirmLabel: string
	confirmVariant?: "default" | "destructive"
	pendingLabel?: string
	cancelLabel: string
	onConfirm: () => void
	pending?: boolean
	error?: ReactNode
	typeToConfirm?: TypeToConfirm
}

type ConfirmDialogBodyProps = Omit<ConfirmDialogProps, "open" | "onOpenChange"> & {
	onCancel: () => void
}

function useTypeToConfirm(typeToConfirm: TypeToConfirm | undefined) {
	const [confirmation, setConfirmation] = useState("")
	const inputId = useId()
	const satisfied = typeToConfirm === undefined || confirmation === typeToConfirm.value

	return { confirmation, inputId, satisfied, setConfirmation }
}

function TypeToConfirmField({
	typeToConfirm,
	inputId,
	confirmation,
	onChange,
}: {
	typeToConfirm: TypeToConfirm
	inputId: string
	confirmation: string
	onChange: (value: string) => void
}) {
	return (
		<div className="space-y-2">
			<Label htmlFor={inputId}>{typeToConfirm.label}</Label>
			<Input
				id={inputId}
				value={confirmation}
				onChange={(event) => onChange(event.target.value)}
				placeholder={typeToConfirm.placeholder}
				autoComplete="off"
			/>
		</div>
	)
}

function ConfirmDescription({ description }: { description: ReactNode }) {
	if (description == null) return null
	return <DialogDescription>{description}</DialogDescription>
}

function ConfirmError({ error }: { error: ReactNode }) {
	if (error == null) return null
	return (
		<div role="alert" className="text-destructive text-sm">
			{error}
		</div>
	)
}

function ConfirmDialogBody({
	title,
	description,
	children,
	confirmLabel,
	confirmVariant = "destructive",
	pendingLabel,
	cancelLabel,
	onConfirm,
	pending = false,
	error,
	typeToConfirm,
	onCancel,
}: ConfirmDialogBodyProps) {
	const { confirmation, inputId, satisfied, setConfirmation } = useTypeToConfirm(typeToConfirm)
	const confirmDisabled = pending || !satisfied
	const confirmText = pending ? (pendingLabel ?? confirmLabel) : confirmLabel

	return (
		<>
			<DialogHeader>
				<DialogTitle>{title}</DialogTitle>
				<ConfirmDescription description={description} />
			</DialogHeader>
			{children}
			<ConfirmError error={error} />
			{typeToConfirm ? (
				<TypeToConfirmField
					typeToConfirm={typeToConfirm}
					inputId={inputId}
					confirmation={confirmation}
					onChange={setConfirmation}
				/>
			) : null}
			<DialogFooter>
				<Button variant="outline" disabled={pending} onClick={onCancel}>
					{cancelLabel}
				</Button>
				<Button variant={confirmVariant} disabled={confirmDisabled} onClick={onConfirm}>
					{confirmText}
				</Button>
			</DialogFooter>
		</>
	)
}

function ConfirmDialog({ open, onOpenChange, pending = false, ...props }: ConfirmDialogProps) {
	function handleOpenChange(next: boolean) {
		if (!next && pending) return
		onOpenChange(next)
	}

	return (
		<AlertDialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
			<DialogContent showCloseButton={false}>
				<ConfirmDialogBody {...props} pending={pending} onCancel={() => handleOpenChange(false)} />
			</DialogContent>
		</AlertDialogPrimitive.Root>
	)
}

export { ConfirmDialog }

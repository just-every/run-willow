import { canAbout, type Actor } from '../actor'

export const BENEFITS_PATH = '/app/benefits'

export const benefitsHR = (actor: Actor, person: string) =>
  canAbout(actor, 'people.manage', person) && canAbout(actor, 'people.private', person)

export const readsBenefits = (actor: Actor, person: string) =>
  actor.personId === person || benefitsHR(actor, person)

export const reviewsBenefits = (actor: Actor, person: string) =>
  actor.personId !== person && benefitsHR(actor, person)
